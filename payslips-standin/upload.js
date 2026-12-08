/*
 * The stand-in's upload and sorting, as the HRX Payslip Design Plan describes it
 * (D4, D5, section 7), for trying the Upload and release tab locally. Not used by the app.
 *
 * - One upload at a time: a second is refused, with the name of whoever is uploading.
 * - Sorting runs in the background, one file a second or so, and its progress is kept
 *   here, so the page can pick it up again after a reload or a session timeout.
 * - "Reading" a payslip: the dummy PDFs carry their details as plain text, which stands
 *   in for the document extraction service. Any other PDF cannot be read.
 */
"use strict";

const files = require("./files");

// The limits proposed in section 7 of the plan.
const LIMITS = { pdf: 5 * 1024 * 1024, zip: 50 * 1024 * 1024, filesInZip: 500, unpacked: 100 * 1024 * 1024 };

// A little slower than real, so the progress can be seen.
const SORT_EVERY_MS = 700;

module.exports = function (ctx) {
	let batch = null;
	const seen = new Set(); // name|size of every file already uploaded

	// People marked as needing no payslip for a pay run: "yyyy-MM|email" -> { reason, note, by }
	const notExpected = new Map();

	const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
		.replace(/\b(mr|mrs|ms|miss|dr)\b\.?/g, "").replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean).sort().join(" ");

	// How many single-letter changes turn one name into another (for near matches)
	function distance(a, b) {
		const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
		for (let j = 1; j <= b.length; j++) {
			d[0][j] = j;
		}
		for (let i = 1; i <= a.length; i++) {
			for (let j = 1; j <= b.length; j++) {
				d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
			}
		}
		return d[a.length][b.length];
	}

	/**
	 * What the "extraction service" reads from a file: the dummy payslips carry their
	 * details as plain text. A PDF with no such text (a scan) reads as blank; a file
	 * that is not a PDF at all fails to read.
	 * @returns {object|null} name, number, payDate, net, currency - or null when reading failed
	 */
	function read(data) {
		if (!data || data.slice(0, 5).toString("latin1") !== "%PDF-") {
			return null;
		}
		const text = data.toString("latin1");
		const get = (label) => {
			const m = new RegExp("\\(" + label + ":\\s+([^)]*)\\)").exec(text);
			return m ? m[1].trim() : "";
		};
		const net = /^([\d.]+)\s+([A-Z]{3})$/.exec(get("Net pay"));
		return {
			name: /DUMMY PAYSLIP/.test(text) ? get("Employee") : "",
			number: get("Payroll number"),
			payDate: /^\d{4}-\d{2}-\d{2}$/.test(get("Pay date")) ? get("Pay date") : "",
			net: net ? net[1] : "",
			currency: net ? net[2] : ""
		};
	}

	/**
	 * Sorts what was read to a person, as section 7 of the plan sets out: the saved payroll
	 * number first, then the name; anything uncertain becomes an exception of a kind.
	 * @returns {object} person (or null), kind ("" when matched), reason and candidates (emails)
	 */
	function match(found) {
		const people = ctx.PEOPLE;
		if (!found) {
			return { person: null, kind: "Unreadable", reason: "This file could not be read" };
		}
		if (!found.name) {
			return { person: null, kind: "NoName", reason: "No name could be read from this payslip" };
		}
		const byNumber = found.number ? people.find((p) => p.payroll === found.number) : null;
		const byName = people.filter((p) => norm(p.name) === norm(found.name));
		const initial = /^([A-Za-z])\.?\s+(\w+)$/.exec(found.name.trim());
		if (initial && !byNumber) {
			const could = people.filter((p) => p.name.split(" ").pop().toLowerCase() === initial[2].toLowerCase() &&
				p.name[0].toLowerCase() === initial[1].toLowerCase());
			if (could.length > 1) {
				return { person: null, kind: "Ambiguous", reason: "More than one person could be \u201c" + found.name + "\u201d",
					candidates: could.map((p) => p.email) };
			}
			if (could.length === 1) {
				byName.push(could[0]);
			}
		}
		let person = byNumber || (byName.length === 1 ? byName[0] : null);
		if (byNumber && byName.length === 1 && byName[0] !== byNumber) {
			return { person: byName[0], kind: "NumberChanged", reason: "The payroll number " + found.number + " belongs to " + byNumber.name,
				candidates: [byName[0].email, byNumber.email] };
		}
		if (!byNumber && byName.length === 1 && found.number && found.number !== byName[0].payroll) {
			return { person: byName[0], kind: "NumberChanged", reason: "Payroll number has changed: " + byName[0].payroll + " is saved, the payslip says " + found.number,
				candidates: [byName[0].email] };
		}
		if (!person) {
			const near = people.filter((p) => distance(norm(p.name), norm(found.name)) <= 2);
			if (near.length === 1) {
				return { person: near[0], kind: "LowConfidence", reason: "Name read with low confidence: closest is " + near[0].name,
					candidates: [near[0].email] };
			}
			return { person: null, kind: "NoMatch", reason: "Nobody in HRX has this name" };
		}
		if (person.leftAfter) {
			return { person, kind: "CannotSignIn", reason: person.name + " cannot sign in to HRX" };
		}
		return { person, kind: "", reason: "" };
	}

	/**
	 * The checks on the pay period once the person is known: a date, not in the future,
	 * and no payslip of theirs for that month already.
	 * @returns {object} kind and reason, both "" when the payslip is in order
	 */
	function periodCheck(person, period, ignoreId) {
		if (!period) {
			return { kind: "NoDate", reason: "No date could be read from this payslip" };
		}
		if (period > ctx.runPeriod()) {
			return { kind: "FutureDate", reason: "Pay date is in the future" };
		}
		const other = ctx.payslips.find((p) => p.ID !== ignoreId && p.email === person.email && p.PayPeriod === period &&
			["Released", "Ready", "Scheduled"].includes(p.Status));
		return other ? { kind: "Duplicate", reason: "Duplicate: " + person.name + " already has a payslip for " + ctx.periodLabel(period),
			duplicateOf: other.ID } : { kind: "", reason: "" };
	}

	// Applies a read to a payslip row: sorted to a person and Ready, or an exception
	function sortInto(row, data) {
		const found = read(data);
		const m = match(found);
		const period = found && found.payDate ? found.payDate.slice(0, 7) : "";
		let kind = m.kind;
		let reason = m.reason;
		let duplicateOf = null;
		if ((!kind || kind === "NumberChanged" || kind === "LowConfidence") && m.person) {
			const c = periodCheck(m.person, period, row.ID);
			if (c.kind && !kind) {
				kind = c.kind;
				reason = c.reason;
				duplicateOf = c.duplicateOf || null;
			}
		}
		// A payslip in order, for a month whose payslips have already gone out: held until a
		// payslip admin confirms it should be added (plan, D7: "asks for confirmation first")
		const held = !kind && period && period < ctx.runPeriod() &&
			ctx.payslips.some((p) => p.ID !== row.ID && p.PayPeriod === period && p.Status === "Released");
		Object.assign(row, {
			email: m.person && kind !== "NoMatch" ? m.person.email : null,
			PayPeriod: period || row.PayPeriod,
			PayDate: found && found.payDate || row.PayDate,
			NetPay: found && found.net ? Number(found.net).toFixed(2) : row.NetPay,
			Currency: found && found.currency || row.Currency,
			Status: held ? "Held" : !kind ? "Ready" : kind === "CannotSignIn" ? "SendAnotherWay" : "NeedsAttention",
			Kind: held ? "ReleasedMonth" : kind,
			Reason: held ? "Month already released" : reason,
			Candidates: m.candidates || [],
			DuplicateOf: duplicateOf,
			NameRead: found ? found.name : "",
			NumberRead: found ? found.number : "",
			data
		});
	}

	function sortOne(item) {
		const row = ctx.addPayslip(ctx.PEOPLE[0], ctx.runPeriod(), {});
		Object.assign(row, { ReleasedAt: null, ReleasedBy: "", BatchID: batch.ID, FileName: item.name });
		sortInto(row, item.data);
		return row;
	}

	// Who has no payslip for a pay run (not counting rejected or replaced ones), and is not
	// marked as needing none
	function missingFor(period) {
		return ctx.PEOPLE.filter((p) => !p.leftAfter && !ctx.payslips.some((q) => q.email === p.email &&
			q.PayPeriod === period && !["Rejected", "Replaced"].includes(q.Status)));
	}

	function finish() {
		const rows = ctx.payslips.filter((p) => p.BatchID === batch.ID);
		const periods = [...new Set(rows.map((p) => p.PayPeriod))].sort();
		const run = ctx.runPeriod();
		// Who has nothing - only for the current pay run, so loading old months lists nobody
		const nothingFor = periods.includes(run) ? missingFor(run).filter((p) => !notExpected.has(run + "|" + p.email)).map((p) => p.name) : [];
		Object.assign(batch, {
			State: "Done",
			FinishedAt: new Date().toISOString(),
			Summary: {
				sorted: rows.length,
				matched: rows.filter((p) => p.Status === "Ready").length,
				attention: rows.filter((p) => p.Status === "NeedsAttention" || p.Status === "SendAnotherWay").length,
				periods,
				nothingFor,
				// Months already released that this upload has payslips for, waiting to be confirmed
				held: heldMonths(rows),
				cannotSignIn: rows.filter((p) => p.Kind === "CannotSignIn").map((p) => ctx.PEOPLE.find((q) => q.email === p.email).name),
				ignored: batch.ignored
			}
		});
		ctx.record(batch.ByName, "Uploaded", rows.length + " payslips" + (periods.length ? " for " +
			periods.map(ctx.periodLabel).join(", ") : "") + " (" + batch.Summary.matched + " matched, " + batch.Summary.attention + " need attention)");
	}

	// The payslips held because their month has already been released, by month
	function heldMonths(rows) {
		const byMonth = {};
		rows.filter((p) => p.Status === "Held").forEach((p) => {
			byMonth[p.PayPeriod] = (byMonth[p.PayPeriod] || 0) + 1;
		});
		return Object.keys(byMonth).sort().map((period) => ({ period, count: byMonth[period] }));
	}

	// One payslip that needs a person, by ID
	function exceptionRow(id) {
		return ctx.payslips.find((p) => p.ID === id && ["NeedsAttention", "SendAnotherWay"].includes(p.Status));
	}
	const fail = (status, message) => ({ status, body: { error: { message } } });
	const ok = (value) => ({ status: 200, body: { value: JSON.stringify(value) } });
	const locked = () => batch && batch.State === "Sorting";

	return {
		LIMITS,

		notExpected,
		missingFor,

		/**
		 * Fixes an exception: the person, the month and - for a second payslip in a month -
		 * whether it is an extra payslip or replaces the existing one. The payslip becomes
		 * Ready, and the payroll number read is saved for the person.
		 */
		resolve(by, args) {
			const row = exceptionRow(args.payslip);
			const person = ctx.PEOPLE.find((p) => p.employeeId === args.employee);
			if (!row) {
				return fail(404, "That payslip no longer needs attention.");
			}
			if (!person) {
				return fail(400, "Choose who this payslip is for.");
			}
			if (person.leftAfter) {
				return fail(400, person.name + " cannot sign in to HRX. Send it another way instead.");
			}
			const period = args.period || row.PayPeriod;
			const check = periodCheck(person, period, row.ID);
			if (check.kind === "FutureDate") {
				return fail(400, "A future month cannot be chosen.");
			}
			if (check.kind === "Duplicate" && args.mode !== "extra" && args.mode !== "replace") {
				return fail(409, check.reason + ". Add it as an extra payslip or replace the existing one.");
			}
			if (check.kind === "Duplicate" && args.mode === "replace") {
				const old = ctx.payslips.find((p) => p.ID === check.duplicateOf);
				old.Status = "Replaced";
				row.ReplacesID = old.ID;
			}
			Object.assign(row, {
				email: person.email,
				PayPeriod: period,
				Status: "Ready",
				Kind: "",
				Reason: "",
				Candidates: [],
				DuplicateOf: null,
				ExtraLabel: check.kind === "Duplicate" && args.mode === "extra" ? (args.extraLabel || "Other") : row.ExtraLabel
			});
			if (row.NumberRead) {
				person.payroll = row.NumberRead;
			}
			ctx.record(by, "Fixed", person.name + ", " + ctx.periodLabel(period) + (row.ExtraLabel ? " (" + row.ExtraLabel + ")" : ""));
			return ok({ ok: true });
		},

		reject(by, args) {
			const row = exceptionRow(args.payslip);
			const reason = String(args.reason || "").trim();
			if (!row) {
				return fail(404, "That payslip no longer needs attention.");
			}
			if (!reason) {
				return fail(400, "Give a reason for rejecting it.");
			}
			Object.assign(row, { Status: "Rejected", Reason: reason, Kind: "" });
			ctx.record(by, "Rejected", (row.FileName || "A payslip") + ": " + reason);
			return ok({ ok: true });
		},

		// A payslip for someone who cannot sign in, sent to them outside HRX
		markSent(by, args) {
			const row = exceptionRow(args.payslip);
			if (!row || row.Status !== "SendAnotherWay") {
				return fail(404, "That payslip is not waiting to be sent another way.");
			}
			Object.assign(row, { Status: "Sent", Kind: "", Reason: "Sent another way" });
			ctx.record(by, "Sent another way", ctx.PEOPLE.find((p) => p.email === row.email).name + ", " + ctx.periodLabel(row.PayPeriod));
			return ok({ ok: true });
		},

		// Reads a payslip again (after a reading failure)
		retry(by, args) {
			const row = exceptionRow(args.payslip);
			if (!row) {
				return fail(404, "That payslip no longer needs attention.");
			}
			sortInto(row, row.data);
			return ok({ status: row.Status, reason: row.Reason });
		},

		/** @returns {Array<{period: string, count: number}>} every month with payslips held, from any upload */
		heldMonths: () => heldMonths(ctx.payslips),

		/**
		 * The answer to "these payslips are for a month already released - add them?":
		 * add makes them Ready (released with the next release, no notification for an
		 * older month); otherwise they are rejected.
		 */
		confirmReleasedMonth(by, args) {
			const rows = ctx.payslips.filter((p) => p.Status === "Held" && p.PayPeriod === args.period);
			if (!rows.length) {
				return fail(404, "Nothing is waiting for that month.");
			}
			rows.forEach((p) => Object.assign(p, args.add ?
				{ Status: "Ready", Kind: "", Reason: "" } :
				{ Status: "Rejected", Kind: "", Reason: "Not added: " + ctx.periodLabel(p.PayPeriod) + " had already been released" }));
			ctx.record(by, args.add ? "Added to a released month" : "Not added to a released month",
				rows.length + " payslip" + (rows.length === 1 ? "" : "s") + " for " + ctx.periodLabel(args.period));
			return ok({ count: rows.length });
		},

		markNotExpected(by, args) {
			const person = ctx.PEOPLE.find((p) => p.employeeId === args.employee);
			if (!person || !args.reason) {
				return fail(400, "Choose the person and the reason.");
			}
			notExpected.set(args.period + "|" + person.email, { reason: args.reason, note: args.note || "", by });
			ctx.record(by, "Not expected", person.name + ", " + ctx.periodLabel(args.period) + ": " + args.reason + (args.note ? " (" + args.note + ")" : ""));
			return ok({ ok: true });
		},

		undoNotExpected(by, args) {
			const person = ctx.PEOPLE.find((p) => p.employeeId === args.employee);
			if (!person) {
				return fail(400, "Choose the person.");
			}
			notExpected.delete(args.period + "|" + person.email);
			ctx.record(by, "Expected again", person.name + ", " + ctx.periodLabel(args.period));
			return ok({ ok: true });
		},

		isLocked: locked,

		/** @returns {object|null} the running or most recent upload, without its files */
		current() {
			if (!batch) {
				return null;
			}
			const out = Object.assign({}, batch);
			delete out.queue;
			delete out.ignored;
			return out;
		},

		/**
		 * Starts sorting an upload in the background.
		 * @returns {{status: number, body: object}} the answer to send
		 */
		start(person, uploaded) {
			if (batch && batch.State === "Sorting") {
				return { status: 409, body: { error: { message: batch.ByName + " is uploading payslips right now. You can upload once they have finished." } } };
			}
			const ignored = [];
			const queue = [];
			const take = (name, data, from) => {
				const label = from ? from + "/" + name : name;
				if (!name || name.startsWith(".") || /^(thumbs\.db|desktop\.ini)$/i.test(name) || /(^|\/)__MACOSX\//.test(label)) {
					ignored.push({ name: label, reason: "hidden or system file" });
				} else if (/\.zip$/i.test(name)) {
					ignored.push({ name: label, reason: "a zip inside a zip" });
				} else if (!/\.pdf$/i.test(name)) {
					ignored.push({ name: label, reason: "not a PDF" });
				} else if (data.length > LIMITS.pdf) {
					ignored.push({ name: label, reason: "over 5 MB" });
				} else if (seen.has(name + "|" + data.length)) {
					ignored.push({ name: label, reason: "already uploaded" });
				} else {
					queue.push({ name, data });
				}
			};
			for (const file of uploaded) {
				if (/\.zip$/i.test(file.name)) {
					if (file.data.length > LIMITS.zip) {
						return { status: 400, body: { error: { message: file.name + " is over 50 MB. Upload it in smaller zips." } } };
					}
					const z = files.unzip(file.data, LIMITS.unpacked, LIMITS.filesInZip);
					const why = { password: " is protected by a password. Export it again without one.", tooBig: " unpacks to more than 100 MB.",
						tooMany: " holds more than 500 files. Upload it in smaller zips.", unsupported: " could not be opened." }[z.error];
					if (why) {
						return { status: 400, body: { error: { message: file.name + why } } };
					}
					z.entries.forEach((e) => take(e.name, e.data, e.path.includes("/") ? e.path.split("/").slice(0, -1).join("/") : ""));
				} else {
					take(file.name, file.data, "");
				}
			}
			if (!queue.length) {
				return { status: 400, body: { error: { message: "There are no payslips to sort in what was uploaded." + (ignored.length ? " Ignored: " +
					ignored.map((i) => i.name + " (" + i.reason + ")").join(", ") : "") } } };
			}
			batch = {
				ID: "batch-" + Date.now(),
				By: person.email,
				ByName: person.name,
				StartedAt: new Date().toISOString(),
				State: "Sorting",
				Total: queue.length,
				Sorted: 0,
				queue,
				ignored
			};
			queue.forEach((q) => seen.add(q.name + "|" + q.data.length));
			const tick = () => {
				const item = batch.queue.shift();
				if (!item) {
					finish();
					return;
				}
				sortOne(item);
				batch.Sorted++;
				setTimeout(tick, SORT_EVERY_MS);
			};
			setTimeout(tick, SORT_EVERY_MS);
			return { status: 202, body: { value: JSON.stringify(this.current()) } };
		},

		/**
		 * A zip of dummy payslips to try the upload with (testing aid; the app never asks).
		 * @param {string} kind "month" (this month's run, with things to fix), "old" (history)
		 *   or "released" (months already released)
		 * @returns {Buffer} the zip
		 */
		sampleZip(kind) {
			const run = ctx.runPeriod();
			const slip = (name, number, payDate, net, currency) => ctx.files.pdf([
				"DUMMY PAYSLIP - FOR TESTING ONLY", "",
				"Employee:        " + name, "Payroll number:  " + number, "Pay date:        " + payDate, "",
				"Net pay:         " + net + " " + currency
			]);
			const day = ctx.payDateOf(run);
			// A corrected October payslip for Helen (her first was recalled) and a second
			// November one for Megan: October and November have already been released
			if (kind === "released") {
				return ctx.files.zip([
					{ name: "Payslip " + ctx.payDateOf("2026-10") + " (Helen corrected).pdf", data: slip("MARSH, Helen", "P0419", ctx.payDateOf("2026-10"), "2512.80", "GBP") },
					{ name: "Payslip " + ctx.payDateOf("2026-11") + " (Megan).pdf", data: slip("Megan Price", "P0377", ctx.payDateOf("2026-11"), "2690.12", "GBP") }
				]);
			}
			const entries = kind === "old" ? ["2025-01", "2025-02", "2025-03"].flatMap((m) => [
				{ name: "Payslip " + ctx.payDateOf(m) + " (Helen).pdf", data: slip("MARSH, Helen", "P0419", ctx.payDateOf(m), "2480.10", "GBP") },
				{ name: "Payslip " + ctx.payDateOf(m) + " (Sam).pdf", data: slip("Sam Evans", "P0102", ctx.payDateOf(m), "3101.20", "GBP") }
			]) : [
				{ name: "Payslip " + day + " (01).pdf", data: slip("MARSH, Helen", "P0419", day, "2498.37", "GBP") },
				{ name: "Payslip " + day + " (02).pdf", data: slip("NOWAK Anna", "PL207", day, "9861.00", "PLN") },
				{ name: "Payslip " + day + " (03).pdf", data: slip("Megan Price", "P0377", day, "2690.12", "GBP") },
				{ name: "Payslip " + day + " (04).pdf", data: slip("Ryan Walsh", "P0999", day, "2100.00", "GBP") },
				{ name: "Payslip " + day + " (05).pdf", data: slip("Oliver Grant", "P0233", "", "2215.08", "GBP") },
				{ name: "Payslip " + day + " (06).pdf", data: slip("L. Bennett", "", day, "2310.44", "GBP") },
				{ name: "Payslip " + day + " (07).pdf", data: slip("Sneha Pattil", "", day, "72000.00", "INR") },
				{ name: "Payslip " + day + " (08).pdf", data: slip("Callum Reid", "P0455", day, "1990.40", "GBP") },
				{ name: "Payslip " + day + " (09).pdf", data: slip("Rohan Deshmukh", "A2001", day, "85120.00", "INR") },
				{ name: "Scanned payslip.pdf", data: ctx.files.pdf(["scanned image - no text"]) },
				{ name: "Damaged payslip.pdf", data: Buffer.from("not really a pdf") },
				{ name: ".DS_Store", data: Buffer.from("x") },
				{ name: "Thumbs.db", data: Buffer.from("x") },
				{ name: "Read me.txt", data: Buffer.from("payroll export") }
			];
			return ctx.files.zip(entries);
		}
	};
};
