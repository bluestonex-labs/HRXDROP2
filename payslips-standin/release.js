/*
 * The stand-in's spot check and release, as the HRX Payslip Design Plan describes them
 * (D5 spot check, D6 releasing, section 7 rules), for trying the Upload and release tab
 * locally. Not used by the app.
 *
 * - Spot check: HRX picks the larger of 5 or 10% of the matched payslips, at least one
 *   from each office. After a failed check, every matched payslip must be checked.
 * - Release is allowed only with no exceptions left, nobody missing from the pay run
 *   (unless marked not expected), the spot check done and the matched list ticked.
 * - Release in 15 minutes (shortened here to SCHEDULE_MS so it can be tried), now, on
 *   pay day at 09:00, or as a pilot to the payslip admins only. One upload or release
 *   at a time.
 * - Emergency release: only what is in order, with a reason; not after a failed check.
 */
"use strict";

// "Release in 15 minutes", shortened so the stand-in can be tried
const SCHEDULE_MS = 20 * 1000;

module.exports = function (ctx) {
	const releases = [];
	let spot = { picks: [], checked: {}, failed: false, forKey: "" };
	let timer = null;

	const ready = () => ctx.payslips.filter((p) => p.Status === "Ready");
	// The spot check covers payslips waiting to go too, so cancelling a release keeps it
	const checkable = () => ctx.payslips.filter((p) => p.Status === "Ready" || p.Status === "Scheduled");
	const personOf = (p) => ctx.PEOPLE.find((q) => q.email === p.email);
	const fail = (status, message) => ({ status, body: { error: { message } } });
	const ok = (value) => ({ status: 200, body: { value: JSON.stringify(value) } });

	// The spot check's picks are chosen again whenever the matched payslips change.
	// Checks already made still count for payslips that are still in the list.
	function picks() {
		const list = checkable();
		const key = list.map((p) => p.ID).sort().join(",");
		if (spot.forKey === key) {
			return spot;
		}
		const size = Math.min(list.length, Math.max(5, Math.ceil(list.length * 0.1)));
		const officeOf = (id) => (personOf(list.find((p) => p.ID === id)) || {}).office || "";
		const checked = Object.fromEntries(Object.entries(spot.checked).filter(([id]) => list.some((p) => p.ID === id)));
		const chosen = new Set(Object.keys(checked));
		// At least one from each office, then the rest at random
		const shuffled = list.map((p) => p.ID).sort(() => Math.random() - 0.5);
		shuffled.forEach((id) => {
			if (![...chosen].some((c) => officeOf(c) === officeOf(id))) {
				chosen.add(id);
			}
		});
		shuffled.forEach((id) => {
			if (chosen.size < size) {
				chosen.add(id);
			}
		});
		spot = { picks: [...chosen], checked, failed: spot.failed, forKey: key };
		return spot;
	}

	// After a failed check, every matched payslip must be checked
	const toCheck = () => (picks().failed ? checkable().map((p) => p.ID) : picks().picks);

	/** @returns {object} what stands between the matched payslips and release */
	function check() {
		const run = ctx.runPeriod();
		const s = picks();
		const need = toCheck();
		const done = need.filter((id) => s.checked[id] === "pass").length;
		const exceptions = ctx.payslips.filter((p) => ["NeedsAttention", "SendAnotherWay"].includes(p.Status));
		const periods = [...new Set(ready().map((p) => p.PayPeriod))].sort();
		// Who has nothing only matters for this month's pay run, not when loading old months
		const missing = periods.includes(run) ? ctx.uploads.missingFor(run).filter((p) => !ctx.uploads.notExpected.has(run + "|" + p.email)) : [];
		// Months before last month are history: added to people's payslips without a
		// notification (HRX only notifies about this month's and last month's payslips)
		const [y, m] = run.split("-").map(Number);
		const lastMonth = m === 1 ? (y - 1) + "-12" : y + "-" + String(m - 1).padStart(2, "0");
		const history = periods.filter((p) => p < lastMonth);
		const blockers = [];
		// A payslip that needs a person: its reason says who when HRX knows, otherwise the name read
		exceptions.forEach((p) => blockers.push({ payslip: p.ID, kind: "exception",
			text: personOf(p) ? p.Reason : "\u201c" + (p.NameRead || p.FileName || "A payslip") + "\u201d: " + p.Reason }));
		ctx.uploads.heldMonths().forEach((h) => blockers.push({ kind: "held", period: h.period,
			text: h.count + " payslip" + (h.count === 1 ? "" : "s") + " for " + ctx.periodLabel(h.period) + " (already released) waiting to be added" }));
		missing.forEach((p) => blockers.push({ kind: "missing", text: p.name + " has no payslip for " + ctx.periodLabel(run) }));
		if (ready().length && done < need.length) {
			blockers.push({ kind: "spot", text: s.failed ? "A spot check failed: every matched payslip must be checked (" + done + " of " + need.length + ")" :
				"Spot check not finished (" + done + " of " + need.length + ")" });
		}
		const scheduled = releases.find((r) => r.State === "Scheduled");
		return {
			ready: ready().length,
			readyPeriods: periods,
			history,
			spot: { picks: need, checked: s.checked, done, required: need.length, failed: s.failed },
			blockers,
			canRelease: ready().length > 0 && !blockers.length && !scheduled && !ctx.uploads.isLocked(),
			canEmergency: ready().length > 0 && !s.failed && !scheduled && !ctx.uploads.isLocked(),
			notCovered: [...new Set(exceptions.map((p) => (personOf(p) || {}).name).filter(Boolean).concat(missing.map((p) => p.name)))],
			payDay: ctx.payDateOf(run),
			scheduled: scheduled ? { ID: scheduled.ID, At: scheduled.ScheduledFor, Count: scheduled.Count, ByName: scheduled.ByName } : null
		};
	}

	function doRelease(release) {
		const at = new Date().toISOString();
		const included = ctx.payslips.filter((p) => release.Payslips.includes(p.ID) && ["Scheduled", "Ready"].includes(p.Status));
		included.forEach((p) => Object.assign(p, { Status: "Released", ReleasedAt: at, ReleasedBy: release.ByName, ReleaseID: release.ID }));
		Object.assign(release, { State: "Released", ReleasedAt: at, Count: included.length });
		// The next lot of matched payslips gets a fresh spot check
		if (!checkable().length) {
			spot = { picks: [], checked: {}, failed: false, forKey: "" };
		}
		ctx.record(release.ByName, release.Emergency ? "Emergency release" : release.Mode === "pilot" ? "Pilot release" : "Released",
			included.length + " payslips" + (release.Emergency ? ": " + release.Reason : ""));
	}

	return {
		check: () => ok(check()),

		recordSpotCheck(by, args) {
			const need = toCheck();
			if (!need.includes(args.payslip)) {
				return fail(400, "That payslip is not one to check.");
			}
			const result = args.result === "fail" ? "fail" : "pass";
			// Who HRX had matched it to (a failed check takes the person off it)
			const checkedFor = ctx.payslips.find((q) => q.ID === args.payslip).email;
			spot.checked[args.payslip] = result;
			if (result === "fail") {
				spot.failed = true;
				const p = ctx.payslips.find((q) => q.ID === args.payslip);
				Object.assign(p, { Status: "NeedsAttention", Kind: "NoMatch", Reason: "Spot check failed: the name on the payslip is not " +
					((personOf(p) || {}).name || "the person matched"), email: null });
			}
			ctx.record(by, result === "pass" ? "Spot check passed" : "Spot check failed", ((ctx.PEOPLE.find((q) => q.email === checkedFor) || {}).name ||
				"A payslip") + ", " + ctx.periodLabel(ctx.payslips.find((q) => q.ID === args.payslip).PayPeriod));
			return ok(check());
		},

		/**
		 * Releases the matched payslips: in 15 minutes, now, on pay day at 09:00, or as a
		 * pilot to the payslip admins only.
		 */
		release(by, args, admins) {
			const c = check();
			if (ctx.uploads.isLocked()) {
				return fail(409, "An upload is being sorted. Release once it has finished.");
			}
			if (c.scheduled) {
				return fail(409, c.scheduled.ByName + " has a release waiting to go. Cancel it first, or wait for it.");
			}
			if (!args.checked) {
				return fail(400, "Tick that you have checked the matched list.");
			}
			if (!c.canRelease) {
				return fail(400, "Release is blocked until everything is in order.");
			}
			let list = ready();
			if (args.mode === "pilot") {
				list = list.filter((p) => admins.has(p.email));
				if (!list.length) {
					return fail(400, "None of the matched payslips belongs to a payslip admin, so there is nothing to pilot.");
				}
			}
			const release = { ID: "rel-" + Date.now(), At: new Date().toISOString(), ByName: by, Mode: args.mode || "in15",
				Payslips: list.map((p) => p.ID), Count: list.length, Periods: [...new Set(list.map((p) => p.PayPeriod))].sort(),
				Emergency: false, Reason: "", State: "Scheduled", ScheduledFor: null };
			releases.unshift(release);
			if (release.Mode === "now" || release.Mode === "pilot") {
				doRelease(release);
			} else {
				const when = release.Mode === "payday" ? new Date(ctx.payDateOf(ctx.runPeriod()) + "T09:00:00") : new Date(Date.now() + SCHEDULE_MS);
				if (release.Mode === "payday" && when <= new Date()) {
					releases.shift();
					return fail(400, "Pay day has passed: release now or in 15 minutes instead.");
				}
				release.ScheduledFor = when.toISOString();
				list.forEach((p) => {
					p.Status = "Scheduled";
				});
				clearTimeout(timer);
				timer = setTimeout(() => doRelease(release), when - Date.now());
				ctx.record(by, "Release scheduled", list.length + " payslips, for " + when.toISOString().slice(0, 16).replace("T", " "));
			}
			return ok({ ID: release.ID, State: release.State, ScheduledFor: release.ScheduledFor, Count: release.Count });
		},

		cancelRelease(by, args) {
			const release = releases.find((r) => r.ID === args.release && r.State === "Scheduled");
			if (!release) {
				return fail(404, "There is no release waiting to go.");
			}
			clearTimeout(timer);
			ctx.payslips.filter((p) => release.Payslips.includes(p.ID) && p.Status === "Scheduled").forEach((p) => {
				p.Status = "Ready";
			});
			release.State = "Cancelled";
			ctx.record(by, "Release cancelled", release.Count + " payslips");
			return ok({ ok: true });
		},

		/**
		 * Releases only what is in order, with a reason; refused after a failed spot check.
		 */
		emergencyRelease(by, args) {
			const c = check();
			if (!c.canEmergency) {
				return fail(400, c.spot.failed ? "A spot check failed: check every matched payslip before releasing." : "Nothing can be released now.");
			}
			const reason = String(args.reason || "").trim();
			if (reason.length < 10 || !args.understood) {
				return fail(400, "Give a reason of at least 10 characters and tick that you will tell the people affected.");
			}
			const list = ready();
			const release = { ID: "rel-" + Date.now(), At: new Date().toISOString(), ByName: by, Mode: "now", Payslips: list.map((p) => p.ID),
				Count: list.length, Periods: [...new Set(list.map((p) => p.PayPeriod))].sort(), Emergency: true, Reason: reason,
				NotCovered: c.notCovered, State: "Scheduled" };
			releases.unshift(release);
			doRelease(release);
			return ok({ ID: release.ID, Count: release.Count });
		},

		recent: () => ok(releases.slice(0, 10).map((r) => ({
			ID: r.ID, At: r.ReleasedAt || r.ScheduledFor || r.At, ByName: r.ByName, Mode: r.Mode, Count: r.Count, Periods: r.Periods, State: r.State,
			ScheduledFor: r.ScheduledFor, Emergency: r.Emergency, Reason: r.Reason
		}))),

		isScheduled: () => releases.some((r) => r.State === "Scheduled")
	};
};
