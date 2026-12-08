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

	const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
		.replace(/\b(mr|mrs|ms|miss|dr)\b\.?/g, "").replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean).sort().join(" ");

	// What the "extraction service" reads from a dummy payslip, or null for any other PDF
	function read(data) {
		const text = data.toString("latin1");
		const get = (label) => {
			const m = new RegExp("\\(" + label + ":\\s+([^)]*)\\)").exec(text);
			return m ? m[1].trim() : "";
		};
		if (!/DUMMY PAYSLIP/.test(text)) {
			return null;
		}
		const net = /^([\d.]+)\s+([A-Z]{3})$/.exec(get("Net pay"));
		return {
			name: get("Employee"),
			number: get("Payroll number"),
			payDate: /^\d{4}-\d{2}-\d{2}$/.test(get("Pay date")) ? get("Pay date") : "",
			net: net ? net[1] : "",
			currency: net ? net[2] : ""
		};
	}

	// Matches a payslip to a person: saved payroll number first, then the name
	function match(found) {
		if (!found || !found.name) {
			return { person: null, status: "NeedsAttention", reason: "No name could be read" };
		}
		const byNumber = found.number && ctx.PEOPLE.find((p) => p.payroll === found.number);
		const byName = ctx.PEOPLE.filter((p) => norm(p.name) === norm(found.name));
		const initial = /^([A-Za-z])\.?\s+(\w+)$/.exec(found.name.trim());
		if (initial) {
			const could = ctx.PEOPLE.filter((p) => p.name.split(" ").pop().toLowerCase() === initial[2].toLowerCase() &&
				p.name[0].toLowerCase() === initial[1].toLowerCase());
			if (could.length !== 1) {
				return { person: null, status: "NeedsAttention", reason: "More than one person could be “" + found.name + "”" };
			}
		}
		const person = byNumber || (byName.length === 1 ? byName[0] : null);
		if (!person) {
			return { person: null, status: "NeedsAttention", reason: "Nobody in HRX has this name" };
		}
		if (byNumber && byName.length && byName[0] !== byNumber) {
			return { person: byNumber, status: "NeedsAttention", reason: "Payroll number and name point to different people" };
		}
		if (person.leftAfter) {
			return { person, status: "SendAnotherWay", reason: person.name + " cannot sign in to HRX" };
		}
		return { person, status: "Ready", reason: "" };
	}

	function sortOne(item) {
		const found = read(item.data);
		const m = match(found);
		const period = found && found.payDate ? found.payDate.slice(0, 7) : "";
		let status = m.status;
		let reason = m.reason;
		if (status === "Ready" && !period) {
			status = "NeedsAttention";
			reason = "No date could be read from this payslip";
		} else if (status === "Ready" && period > ctx.runPeriod()) {
			status = "NeedsAttention";
			reason = "Pay date is in the future";
		} else if (status === "Ready" && ctx.payslips.some((p) => p.email === m.person.email && p.PayPeriod === period &&
			["Released", "Ready", "Scheduled"].includes(p.Status))) {
			status = "NeedsAttention";
			reason = "Duplicate: " + m.person.name + " already has a payslip for " + ctx.periodLabel(period);
		}
		const person = m.person || ctx.PEOPLE[0];
		const row = ctx.addPayslip(person, period || ctx.runPeriod(), {
			payDate: found && found.payDate || undefined,
			net: found && found.net ? Number(found.net) : undefined
		});
		Object.assign(row, {
			email: m.person ? m.person.email : null,
			Status: status,
			Reason: reason,
			ReleasedAt: null,
			ReleasedBy: "",
			Currency: found && found.currency || row.Currency,
			NameRead: found ? found.name : "",
			NumberRead: found ? found.number : "",
			BatchID: batch.ID,
			FileName: item.name
		});
		return { row, person: m.person };
	}

	function finish() {
		const rows = ctx.payslips.filter((p) => p.BatchID === batch.ID);
		const periods = [...new Set(rows.map((p) => p.PayPeriod))].sort();
		const run = ctx.runPeriod();
		// Who has nothing - only for the current pay run, so loading old months lists nobody
		const nothingFor = periods.includes(run) ? ctx.PEOPLE.filter((p) => !p.leftAfter && !ctx.payslips.some((q) =>
			q.email === p.email && q.PayPeriod === run && !["Rejected", "Replaced"].includes(q.Status))).map((p) => p.name) : [];
		Object.assign(batch, {
			State: "Done",
			FinishedAt: new Date().toISOString(),
			Summary: {
				sorted: rows.length,
				matched: rows.filter((p) => p.Status === "Ready").length,
				attention: rows.filter((p) => p.Status === "NeedsAttention" || p.Status === "SendAnotherWay").length,
				periods,
				nothingFor,
				cannotSignIn: rows.filter((p) => p.Status === "SendAnotherWay").map((p) => ctx.PEOPLE.find((q) => q.email === p.email).name),
				ignored: batch.ignored
			}
		});
		ctx.record(batch.ByName, "Uploaded", rows.length + " payslips" + (periods.length ? " for " +
			periods.map(ctx.periodLabel).join(", ") : "") + " (" + batch.Summary.matched + " matched, " + batch.Summary.attention + " need attention)");
	}

	return {
		LIMITS,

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
		 * @param {string} kind "month" (this month's run, with things to fix) or "old" (history)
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
			const entries = kind === "old" ? ["2025-01", "2025-02", "2025-03"].flatMap((m) => [
				{ name: "Payslip " + ctx.payDateOf(m) + " (Helen).pdf", data: slip("MARSH, Helen", "P0419", ctx.payDateOf(m), "2480.10", "GBP") },
				{ name: "Payslip " + ctx.payDateOf(m) + " (Sam).pdf", data: slip("Sam Evans", "P0102", ctx.payDateOf(m), "3101.20", "GBP") }
			]) : [
				{ name: "Payslip " + day + " (01).pdf", data: slip("MARSH, Helen", "P0419", day, "2498.37", "GBP") },
				{ name: "Payslip " + day + " (02).pdf", data: slip("NOWAK Anna", "PL207", day, "9861.00", "PLN") },
				{ name: "Payslip " + day + " (03).pdf", data: slip("Megan Price", "P0377", day, "2690.12", "GBP") },
				{ name: "Payslip " + day + " (04).pdf", data: slip("Ryan Walsh", "P0999", day, "2100.00", "GBP") },
				{ name: "Payslip " + day + " (05).pdf", data: slip("Oliver Grant", "P0233", "", "2215.08", "GBP") },
				{ name: "Scanned payslip.pdf", data: ctx.files.pdf(["scanned image - no text"]) },
				{ name: ".DS_Store", data: Buffer.from("x") },
				{ name: "Thumbs.db", data: Buffer.from("x") },
				{ name: "Read me.txt", data: Buffer.from("payroll export") }
			];
			return ctx.files.zip(entries);
		}
	};
};
