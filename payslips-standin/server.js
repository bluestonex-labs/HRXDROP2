/*
 * A stand-in for the payslips service, for trying the Payslips page locally before
 * the real service exists. It is NOT deployed and is not part of the app build: it
 * answers the same addresses the app will call on the real service (/payslips/...),
 * with made-up people and dummy payslips, and keeps everything in memory.
 *
 * Run:   node payslips-standin/server.js        (port 4005, see hrx2026/ui5.yaml)
 *
 * Who you are: the real service reads the signed-in user from their token. Locally
 * there is no sign-in, so the stand-in has a "current user" you can switch while
 * testing - this is a testing aid only, the app never calls it:
 *   http://localhost:4005/standin/signin?as=helen.marsh@example.test
 *   http://localhost:4005/standin/signin?as=sam.evans@example.test&admin=true
 *
 * Uses only Node's own modules, so there is nothing to install.
 */
"use strict";

const http = require("http");
const files = require("./files");

const PORT = Number(process.env.PORT) || 4005;
const ROOT = "/payslips";

/* ── made-up people (names, numbers and amounts are invented) ── */
const PEOPLE = [
	{ email: "helen.marsh@example.test", employeeId: "T1001", name: "Helen Marsh", nameOnPayslip: "MARSH, Helen", payroll: "P0419", office: "Oswestry", currency: "GBP", net: 2494.37 },
	{ email: "sam.evans@example.test", employeeId: "T1002", name: "Sam Evans", nameOnPayslip: "Sam Evans", payroll: "P0102", office: "Oswestry", currency: "GBP", net: 3120.55 },
	{ email: "oliver.grant@example.test", employeeId: "T1003", name: "Oliver Grant", nameOnPayslip: "Oliver Grant", payroll: "P0233", office: "Apphaus", currency: "GBP", net: 2210.08 },
	{ email: "megan.price@example.test", employeeId: "T1004", name: "Megan Price", nameOnPayslip: "Megan Price", payroll: "P0377", office: "Oswestry", currency: "GBP", net: 2687.9 },
	{ email: "rohan.deshmukh@example.test", employeeId: "T1005", name: "Rohan Deshmukh", nameOnPayslip: "Rohan Deshmukh", payroll: "A1042", office: "Aurangabad", currency: "INR", net: 85000 },
	{ email: "anna.nowak@example.test", employeeId: "T1006", name: "Anna Nowak", nameOnPayslip: "NOWAK Anna", payroll: "PL207", office: "Poland", currency: "PLN", net: 9850 },
	// Left in September 2026, so can no longer sign in to HRX
	{ email: "callum.reid@example.test", employeeId: "T1007", name: "Callum Reid", nameOnPayslip: "Callum Reid", payroll: "P0455", office: "Oswestry", currency: "GBP", net: 1990.4, leftAfter: "2026-09" },
	// Two Bennetts, so "L. Bennett" really could be either; and a name a payslip may misspell
	{ email: "laura.bennett@example.test", employeeId: "T1008", name: "Laura Bennett", nameOnPayslip: "Laura Bennett", payroll: "P0612", office: "Oswestry", currency: "GBP", net: 2305.2 },
	{ email: "liam.bennett@example.test", employeeId: "T1009", name: "Liam Bennett", nameOnPayslip: "Liam Bennett", payroll: "PL311", office: "Poland", currency: "PLN", net: 8920 },
	{ email: "sneha.patil@example.test", employeeId: "T1010", name: "Sneha Patil", nameOnPayslip: "Sneha Patil", payroll: "A1077", office: "Aurangabad", currency: "INR", net: 71500 }
];
PEOPLE.forEach((p, i) => {
	p.number = "BSX" + { Oswestry: "OSW", Apphaus: "APP", Aurangabad: "AUR", Poland: "POL" }[p.office] + String(i + 1).padStart(4, "0");
});

// Everything that happens to a payslip is recorded here (the Activity log, stage 5).
// Add-only: nothing in the service changes or removes an entry.
const log = [];
function record(by, action, detail, at) {
	log.push({ ID: "log-" + (log.length + 1), At: at || new Date().toISOString(), By: by, Action: action, Detail: detail });
}

// The payslip admins: on the real service this is the PayslipAdmin role from the BTP
// cockpit. Here it is a list, changed with /standin/signin?admin=true|false.
const admins = new Set(["sam.evans@example.test"]);

let currentUser = process.env.STANDIN_USER || "helen.marsh@example.test";

/* ── dummy payslips: April 2025 to November 2026 for everyone ── */
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function pad(n) {
	return String(n).padStart(2, "0");
}

// UK bank holidays around pay day (the real service uses each office's, from HRX).
const BANK_HOLIDAYS = new Set(["2025-05-26", "2025-08-25", "2025-12-25", "2025-12-26", "2026-05-25", "2026-12-25",
	"2026-12-28", "2027-05-31", "2027-12-27", "2027-12-28"]);

// Pay day: the 26th, or the closest working day before it.
function payDateOf(period) {
	const [y, m] = period.split("-").map(Number);
	const d = new Date(Date.UTC(y, m - 1, 26));
	while (d.getUTCDay() === 0 || d.getUTCDay() === 6 || BANK_HOLIDAYS.has(d.toISOString().slice(0, 10))) {
		d.setUTCDate(d.getUTCDate() - 1);
	}
	return d.toISOString().slice(0, 10);
}

function periodLabel(period) {
	const [y, m] = period.split("-").map(Number);
	return MONTHS[m - 1] + " " + y;
}

let nextId = 1;
const payslips = [];

function addPayslip(person, period, extra) {
	const id = "00000000-0000-4000-8000-" + String(nextId++).padStart(12, "0");
	const payDate = (extra && extra.payDate) || payDateOf(period);
	// A little variation month to month, so the amounts are not all the same
	const wobble = ((nextId * 37) % 23) - 11;
	payslips.push({
		ID: id,
		email: person.email,
		PayPeriod: period,
		PayDate: payDate,
		NetPay: ((extra && extra.net) || person.net + wobble).toFixed(2),
		Currency: person.currency,
		ExtraLabel: (extra && extra.label) || "",
		Status: (extra && extra.status) || "Released",
		ReleasedAt: payDate + "T09:00:00Z",
		ReleasedBy: "Sam Evans",
		Reason: "",
		NameRead: person.nameOnPayslip,
		NumberRead: person.payroll
	});
	return payslips[payslips.length - 1];
}

PEOPLE.forEach((person) => {
	for (let y = 2025, m = 4; y < 2026 || m <= 11; m === 12 ? (y++, m = 1) : m++) {
		const period = y + "-" + pad(m);
		if (!person.leftAfter || period <= person.leftAfter) {
			addPayslip(person, period);
		}
	}
});
// Some made-up history for the Activity log: the last few pay runs
["2026-09", "2026-10", "2026-11"].forEach((period) => {
	const day = payDateOf(period);
	const count = payslips.filter((p) => p.PayPeriod === period).length;
	record("Sam Evans", "Uploaded", count + " payslips for " + periodLabel(period) + " (" + count + " matched, 0 need attention)", day.slice(0, 8) + "20T10:12:00Z");
	record("Sam Evans", "Spot check passed", "Megan Price, " + periodLabel(period), day.slice(0, 8) + "20T10:31:00Z");
	record("Sam Evans", "Release scheduled", count + " payslips, for " + day + " 09:00", day.slice(0, 8) + "20T10:40:00Z");
	record("Sam Evans", "Released", count + " payslips", day + "T09:00:00Z");
});
record("Sam Evans", "Viewed", "Helen Marsh, " + periodLabel("2026-10"), "2026-11-03T14:05:00Z");
record("Sam Evans", "Recalled", "1 payslip: Wrong tax code. Corrected payslip to follow.", "2026-11-03T14:09:00Z");

// Helen has a December bonus payslip, and her October 2026 payslip has been recalled
// and not yet replaced, so her page shows "being corrected".
addPayslip(PEOPLE[0], "2025-12", { label: "Bonus", payDate: "2025-12-19", net: 850 });
Object.assign(payslips.find((p) => p.email === "helen.marsh@example.test" && p.PayPeriod === "2026-10"), {
	Status: "Recalled", Reason: "Wrong tax code. Corrected payslip to follow."
});

// December 2026, the pay run in progress: four matched and waiting, one that needs a
// person, one for the leaver (send another way), one rejected; Helen and Anna have none yet.
["sam.evans", "oliver.grant", "megan.price", "rohan.deshmukh"].forEach((name) => {
	Object.assign(addPayslip(PEOPLE.find((p) => p.email === name + "@example.test"), "2026-12"),
		{ Status: "Ready", ReleasedAt: null, ReleasedBy: "" });
});
Object.assign(addPayslip(PEOPLE[6], "2026-12"), { Status: "SendAnotherWay", ReleasedAt: null, ReleasedBy: "",
	Reason: "Callum Reid cannot sign in to HRX", Kind: "CannotSignIn", FileName: "Payslip 2026-12-24 (13).pdf" });
Object.assign(addPayslip(PEOPLE[3], "2026-12"), { email: null, Status: "NeedsAttention", ReleasedAt: null, ReleasedBy: "",
	NameRead: "L. Bennett", NumberRead: "", Reason: "More than one person could be \u201cL. Bennett\u201d",
	Kind: "Ambiguous", Candidates: ["laura.bennett@example.test", "liam.bennett@example.test"], FileName: "Payslip 2026-12-24 (14).pdf" });
Object.assign(addPayslip(PEOPLE[3], "2026-12"), { email: null, Status: "Rejected", ReleasedAt: null, ReleasedBy: "",
	NameRead: "", NumberRead: "", Reason: "Blank page", FileName: "Payslip 2026-12-24 (15).pdf" });

/* ── what the caller may see ── */

// Released payslips, and recalled ones with no released payslip for that month yet
// (shown only as "being corrected", without the amount or the file).
function myPayslips(email) {
	const mine = payslips.filter((p) => p.email === email);
	return mine.filter((p) => p.Status === "Released" || (p.Status === "Recalled" &&
		!mine.some((q) => q.Status === "Released" && q.PayPeriod === p.PayPeriod))).map((p) => {
		const out = Object.assign({}, p);
		delete out.email;
		// The owner is told a payslip is being corrected, never why, and not who released it
		delete out.Reason;
		delete out.ReleasedBy;
		if (p.Status !== "Released") {
			out.NetPay = null;
			out.Currency = null;
			out.NameRead = null;
			out.NumberRead = null;
		}
		return out;
	}).sort((a, b) => (b.PayDate + b.ExtraLabel).localeCompare(a.PayDate + a.ExtraLabel));
}

/* ── the payslip admins' view of everything ── */

// The month being paid now: this calendar month.
function runPeriod() {
	const now = new Date();
	return now.getFullYear() + "-" + pad(now.getMonth() + 1);
}

function adminRow(p) {
	const person = PEOPLE.find((q) => q.email === p.email) || null;
	return {
		ID: p.ID,
		EmployeeID: person ? person.employeeId : null,
		EmployeeName: person ? person.name : null,
		EmployeeNumber: person ? person.number : null,
		Office: person ? person.office : null,
		CanSignIn: person ? !person.leftAfter : null,
		PayPeriod: p.PayPeriod,
		PayDate: p.PayDate,
		NetPay: p.NetPay,
		Currency: p.Currency,
		ExtraLabel: p.ExtraLabel,
		Status: p.Status,
		Reason: p.Reason,
		ReleasedAt: p.ReleasedAt,
		ReleasedBy: p.ReleasedBy,
		ReleaseID: p.ReleaseID || null,
		NameRead: p.NameRead,
		NumberRead: p.NumberRead,
		FileName: p.FileName || "",
		// For a payslip that needs a person: what kind of exception, who it might be, and
		// which payslip it duplicates
		Kind: p.Kind || "",
		Candidates: (p.Candidates || []).map((email) => {
			const c = PEOPLE.find((q) => q.email === email);
			return { EmployeeID: c.employeeId, Name: c.name, Number: c.number };
		}),
		DuplicateOf: p.DuplicateOf || null
	};
}

// Applies the $filter the app sends: clauses joined by "and", each "Field op 'value'"
// (eq, ne, ge, le) or a bracketed "or" of them. Enough for the app, not all of OData.
function matchesFilter(row, filter) {
	if (!filter) {
		return true;
	}
	const test = (clause) => {
		const m = /^\s*(\w+)\s+(eq|ne|ge|le)\s+(?:'((?:[^']|'')*)'|(null|true|false))\s*$/.exec(clause);
		if (!m) {
			throw new Error("The stand-in cannot read this filter: " + clause);
		}
		const value = m[3] !== undefined ? m[3].replace(/''/g, "'") : JSON.parse(m[4]);
		const field = row[m[1]];
		return { eq: field === value, ne: field !== value, ge: String(field) >= value, le: String(field) <= value }[m[2]];
	};
	return filter.split(/\s+and\s+/).every((part) => {
		const inner = /^\s*\((.*)\)\s*$/.exec(part);
		return inner ? inner[1].split(/\s+or\s+/).some(test) : test(part);
	});
}

function matchesSearch(row, search) {
	const q = (search || "").replace(/^"|"$/g, "").trim().toLowerCase();
	return !q || [row.EmployeeName, row.EmployeeNumber, row.NameRead].some((v) => v && v.toLowerCase().includes(q));
}

function adminRows(query) {
	return payslips.map(adminRow).filter((r) => matchesFilter(r, query.get("$filter")) && matchesSearch(r, query.get("$search")))
		.sort((a, b) => b.PayPeriod.localeCompare(a.PayPeriod) || (!a.EmployeeName) - (!b.EmployeeName) ||
			(a.EmployeeName || "").localeCompare(b.EmployeeName || "") || a.ID.localeCompare(b.ID));
}

function fiscalYearOf(period) {
	const [y, m] = period.split("-").map(Number);
	return m >= 4 ? y : y - 1;
}

// The payslips in a "download several" zip, as the plan describes them.
function bundle(email, kind) {
	const released = myPayslips(email).filter((p) => p.Status === "Released");
	const periods = [...new Set(released.map((p) => p.PayPeriod))].sort().reverse();
	const now = new Date();
	const thisYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
	const kinds = {
		last3: (p) => periods.slice(0, 3).includes(p.PayPeriod),
		last12: (p) => periods.slice(0, 12).includes(p.PayPeriod),
		thisYear: (p) => fiscalYearOf(p.PayPeriod) === thisYear,
		lastYear: (p) => fiscalYearOf(p.PayPeriod) === thisYear - 1
	};
	const names = {
		last3: "Payslips, last 3 months",
		last12: "Payslips, last 12 months",
		thisYear: "Payslips April " + thisYear + " to March " + (thisYear + 1),
		lastYear: "Payslips April " + (thisYear - 1) + " to March " + thisYear
	};
	return kinds[kind] ? { name: names[kind], payslips: released.filter(kinds[kind]) } : null;
}

function fileNameOf(payslip, person) {
	return "Payslip " + periodLabel(payslip.PayPeriod) + (payslip.ExtraLabel ? " (" + payslip.ExtraLabel + ")" : "") +
		" - " + person.name + ".pdf";
}

function pdfOf(payslip, person) {
	return files.pdf([
		"DUMMY PAYSLIP - FOR TESTING ONLY",
		"",
		"Employee:        " + payslip.NameRead,
		"Payroll number:  " + payslip.NumberRead,
		"Pay period:      " + periodLabel(payslip.PayPeriod) + (payslip.ExtraLabel ? " (" + payslip.ExtraLabel + ")" : ""),
		"Pay date:        " + payslip.PayDate,
		"Office:          " + person.office,
		"",
		"Net pay:         " + payslip.NetPay + " " + payslip.Currency,
		"",
		"Made-up data from the HRX payslips stand-in."
	]);
}

/* ── uploading and sorting (upload.js) ── */
const uploads = require("./upload")({
	PEOPLE, payslips, addPayslip, record, runPeriod, periodLabel, payDateOf, files
});
const releases = require("./release")({ PEOPLE, payslips, record, runPeriod, periodLabel, payDateOf, uploads });

/* ── the service's $metadata: just enough for the app to see the service is there ── */
const METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="PayslipService" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityContainer Name="EntityContainer">
        <EntitySet Name="MyPayslips" EntityType="PayslipService.MyPayslips"/>
        <FunctionImport Name="myAccess" Function="PayslipService.myAccess"/>
        <FunctionImport Name="downloadBundle" Function="PayslipService.downloadBundle"/>
        <EntitySet Name="Payslips" EntityType="PayslipService.Payslips"/>
        <EntitySet Name="ActivityLog" EntityType="PayslipService.ActivityLog"/>
        <FunctionImport Name="adminSummary" Function="PayslipService.adminSummary"/>
        <ActionImport Name="recall" Action="PayslipService.recall"/>
        <ActionImport Name="upload" Action="PayslipService.upload"/>
        <FunctionImport Name="currentUpload" Function="PayslipService.currentUpload"/>
        <FunctionImport Name="people" Function="PayslipService.people"/>
        <FunctionImport Name="missingPeople" Function="PayslipService.missingPeople"/>
        <ActionImport Name="resolve" Action="PayslipService.resolve"/>
        <ActionImport Name="reject" Action="PayslipService.reject"/>
        <ActionImport Name="markSent" Action="PayslipService.markSent"/>
        <ActionImport Name="retry" Action="PayslipService.retry"/>
        <ActionImport Name="markNotExpected" Action="PayslipService.markNotExpected"/>
        <ActionImport Name="undoNotExpected" Action="PayslipService.undoNotExpected"/>
        <ActionImport Name="confirmReleasedMonth" Action="PayslipService.confirmReleasedMonth"/>
        <FunctionImport Name="releaseCheck" Function="PayslipService.releaseCheck"/>
        <FunctionImport Name="recentReleases" Function="PayslipService.recentReleases"/>
        <ActionImport Name="recordSpotCheck" Action="PayslipService.recordSpotCheck"/>
        <ActionImport Name="release" Action="PayslipService.release"/>
        <ActionImport Name="cancelRelease" Action="PayslipService.cancelRelease"/>
        <ActionImport Name="emergencyRelease" Action="PayslipService.emergencyRelease"/>
      </EntityContainer>
      <EntityType Name="ActivityLog">
        <Key><PropertyRef Name="ID"/></Key>
        <Property Name="ID" Type="Edm.String" Nullable="false"/>
        <Property Name="At" Type="Edm.DateTimeOffset"/>
        <Property Name="By" Type="Edm.String"/>
        <Property Name="Action" Type="Edm.String"/>
        <Property Name="Detail" Type="Edm.String"/>
      </EntityType>
      <EntityType Name="MyPayslips" HasStream="true">
        <Key><PropertyRef Name="ID"/></Key>
        <Property Name="ID" Type="Edm.Guid" Nullable="false"/>
        <Property Name="PayPeriod" Type="Edm.String" MaxLength="7"/>
        <Property Name="PayDate" Type="Edm.Date"/>
        <Property Name="NetPay" Type="Edm.Decimal" Precision="15" Scale="2"/>
        <Property Name="Currency" Type="Edm.String" MaxLength="3"/>
        <Property Name="ExtraLabel" Type="Edm.String" MaxLength="20"/>
        <Property Name="Status" Type="Edm.String" MaxLength="20"/>
        <Property Name="ReleasedAt" Type="Edm.DateTimeOffset"/>
        <Property Name="NameRead" Type="Edm.String" MaxLength="250"/>
        <Property Name="NumberRead" Type="Edm.String" MaxLength="40"/>
      </EntityType>
      <Function Name="myAccess"><ReturnType Type="Edm.String"/></Function>
      <Function Name="downloadBundle"><Parameter Name="kind" Type="Edm.String"/><ReturnType Type="Edm.Binary"/></Function>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

/* ── helpers ── */
function send(res, status, body, type, extraHeaders) {
	const isBuffer = Buffer.isBuffer(body);
	const isText = typeof body === "string";
	res.writeHead(status, Object.assign({
		"Content-Type": type || (isText ? "text/plain; charset=utf-8" : "application/json"),
		// Payslip answers are personal: never kept by the browser or anything between
		"Cache-Control": "no-store",
		"X-CSRF-Token": "standin-token"
	}, extraHeaders || {}));
	res.end(isBuffer || isText ? body : JSON.stringify(body));
}

// "inline", so a payslip can be shown in the app's viewer straight from this address;
// the file name is still given, for saving.
function sendFile(res, buffer, type, fileName) {
	send(res, 200, buffer, type, {
		"Content-Disposition": "inline; filename*=UTF-8''" + encodeURIComponent(fileName)
	});
}

function me() {
	return PEOPLE.find((p) => p.email === currentUser) || null;
}

/* ── the server ── */
const server = http.createServer((req, res) => {
	const url = new URL(req.url, "http://localhost");
	const path = decodeURIComponent(url.pathname);

	// Testing aid: switch who the stand-in treats as signed in.
	if (path === "/standin/signin") {
		const as = (url.searchParams.get("as") || "").toLowerCase();
		if (!PEOPLE.some((p) => p.email === as)) {
			return send(res, 400, "Unknown person. Known: " + PEOPLE.map((p) => p.email).join(", "));
		}
		currentUser = as;
		if (url.searchParams.has("admin")) {
			if (url.searchParams.get("admin") === "true") {
				admins.add(as);
			} else {
				admins.delete(as);
			}
		}
		return send(res, 200, "Signed in as " + as + (admins.has(as) ? " (payslip admin)" : ""));
	}

	// Testing aid: a zip of dummy payslips to try the upload with.
	if (path === "/standin/sample.zip") {
		const kind = ["old", "released"].includes(url.searchParams.get("kind")) ? url.searchParams.get("kind") : "month";
		res.setHeader("Access-Control-Allow-Origin", "*");
		return sendFile(res, uploads.sampleZip(kind), "application/zip", "sample-" + kind + "-payslips.zip");
	}

	if (!path.startsWith(ROOT)) {
		return send(res, 404, "Not found");
	}
	const rest = path.slice(ROOT.length);

	// The service document; the app also fetches its write token from here.
	if (rest === "" || rest === "/") {
		return send(res, 200, { value: [{ name: "MyPayslips", url: "MyPayslips" }] });
	}

	if (rest === "/$metadata") {
		return send(res, 200, METADATA, "application/xml");
	}

	const person = me();
	if (!person) {
		return send(res, 401, { error: { message: "Not signed in" } });
	}

	// Who is calling, and whether they are a payslip admin. The real service decides
	// the admin flag from the PayslipAdmin role in the caller's token.
	if (rest === "/myAccess()") {
		return send(res, 200, {
			value: JSON.stringify({
				employeeId: person.employeeId,
				name: person.name,
				isPayslipAdmin: admins.has(person.email)
			})
		});
	}

	// The caller's own payslips - only ever their own, whoever they are.
	if (rest === "/MyPayslips") {
		return send(res, 200, { value: myPayslips(person.email) });
	}

	// One of the caller's own released payslips, as a PDF.
	let match = /^\/MyPayslips\(([0-9a-f-]{36})\)\/content$/.exec(rest);
	if (match) {
		const payslip = myPayslips(person.email).find((p) => p.ID === match[1] && p.Status === "Released");
		if (!payslip) {
			return send(res, 404, { error: { message: "No such payslip of yours." } });
		}
		return sendFile(res, pdfOf(payslip, person), "application/pdf", fileNameOf(payslip, person));
	}

	// Several of the caller's own payslips as one zip.
	match = /^\/downloadBundle\(kind='([A-Za-z0-9]+)'\)$/.exec(rest);
	if (match) {
		const set = bundle(person.email, match[1]);
		if (!set) {
			return send(res, 400, { error: { message: "Unknown kind: " + match[1] } });
		}
		if (!set.payslips.length) {
			return send(res, 404, { error: { message: "There are no payslips in that period." } });
		}
		const entries = set.payslips.map((p) => ({ name: fileNameOf(p, person), data: pdfOf(p, person) }));
		return sendFile(res, files.zip(entries), "application/zip", set.name + ".zip");
	}

	/* ── payslip admins only from here: the real service checks the PayslipAdmin role ── */
	if (/^\/(Payslips|adminSummary|recall|upload|currentUpload|people|missingPeople|resolve|reject|markSent|retry|markNotExpected|undoNotExpected|confirmReleasedMonth|ActivityLog|releaseCheck|recordSpotCheck|release|cancelRelease|emergencyRelease|recentReleases)/.test(rest) &&
		!admins.has(person.email)) {
		return send(res, 403, { error: { message: "Only payslip admins can do that." } });
	}

	// This month's pay run at a glance, and the offices to filter by.
	if (rest === "/adminSummary()") {
		const run = runPeriod();
		const active = PEOPLE.filter((p) => !p.leftAfter);
		const releasedFor = new Set(payslips.filter((p) => p.PayPeriod === run && p.Status === "Released" && !p.ExtraLabel).map((p) => p.email));
		const anyFor = new Set(payslips.filter((p) => p.PayPeriod === run && p.email && !["Rejected", "Replaced"].includes(p.Status)).map((p) => p.email));
		return send(res, 200, {
			value: JSON.stringify({
				runPeriod: run,
				needsAttention: payslips.filter((p) => ["NeedsAttention", "SendAnotherWay", "Held"].includes(p.Status)).length,
				ready: payslips.filter((p) => ["Ready", "Scheduled"].includes(p.Status)).length,
				releasedForRun: releasedFor.size,
				activePeople: active.length,
				missingForRun: active.filter((p) => !anyFor.has(p.email) && !uploads.notExpected.has(run + "|" + p.email)).length,
				payDay: payDateOf(run),
				offices: [...new Set(PEOPLE.map((p) => p.office))].sort(),
				years: [...new Set(payslips.map((p) => fiscalYearOf(p.PayPeriod)))].sort().reverse()
			})
		});
	}

	// Everyone's payslips, filtered, searched and a page at a time.
	if (rest === "/Payslips/$count") {
		return send(res, 200, String(adminRows(url.searchParams).length));
	}
	if (rest === "/Payslips") {
		let rows;
		try {
			rows = adminRows(url.searchParams);
		} catch (e) {
			return send(res, 400, { error: { message: e.message } });
		}
		const skip = Number(url.searchParams.get("$skip")) || 0;
		const top = url.searchParams.has("$top") ? Number(url.searchParams.get("$top")) : rows.length;
		const select = url.searchParams.get("$select");
		let page = rows.slice(skip, skip + top);
		if (select) {
			const fields = select.split(",");
			page = page.map((r) => Object.fromEntries(fields.map((f) => [f, r[f]])));
		}
		const body = { value: page };
		if (url.searchParams.get("$count") === "true") {
			body["@odata.count"] = rows.length;
		}
		return send(res, 200, body);
	}

	// Someone else's payslip, opened by a payslip admin: recorded.
	match = /^\/Payslips\(([0-9a-f-]{36})\)\/content$/.exec(rest);
	if (match) {
		const payslip = payslips.find((p) => p.ID === match[1]);
		if (!payslip) {
			return send(res, 404, { error: { message: "No such payslip." } });
		}
		const owner = PEOPLE.find((p) => p.email === payslip.email) || { name: payslip.NameRead || "unknown", office: "" };
		record(person.name, "Viewed", owner.name + ", " + periodLabel(payslip.PayPeriod));
		// An uploaded payslip is shown as it was uploaded; the made-up history is drawn
		return sendFile(res, payslip.data || pdfOf(payslip, owner), "application/pdf", payslip.FileName || fileNameOf(payslip, owner));
	}

	// The running or most recent upload: its progress while sorting, its summary after.
	if (rest === "/currentUpload()") {
		const current = uploads.current();
		return send(res, 200, { value: JSON.stringify(current && Object.assign(current, { IsMine: current.By === person.email })) });
	}

	// Everyone a payslip can be sorted to, for the "who is this for" picker.
	if (rest === "/people()") {
		return send(res, 200, { value: JSON.stringify(PEOPLE.map((p) => ({
			EmployeeID: p.employeeId, Name: p.name, Number: p.number, Office: p.office, CanSignIn: !p.leftAfter
		})).sort((a, b) => a.Name.localeCompare(b.Name))) });
	}

	// Who has no payslip for this month's pay run, and who of them is marked not expected.
	if (rest === "/missingPeople()") {
		const run = runPeriod();
		return send(res, 200, { value: JSON.stringify({
			period: run,
			people: uploads.missingFor(run).map((p) => {
				const marked = uploads.notExpected.get(run + "|" + p.email);
				return { EmployeeID: p.employeeId, Name: p.name, Number: p.number, Office: p.office,
					NotExpected: marked ? { Reason: marked.reason, Note: marked.note, By: marked.by } : null };
			})
		}) });
	}

	// Fixing exceptions and the missing list: each takes a JSON body.
	const ACTIONS = { "/resolve": "resolve", "/reject": "reject", "/markSent": "markSent", "/retry": "retry",
		"/markNotExpected": "markNotExpected", "/undoNotExpected": "undoNotExpected", "/confirmReleasedMonth": "confirmReleasedMonth" };
	if (ACTIONS[rest] && req.method === "POST") {
		let raw = "";
		req.on("data", (chunk) => {
			raw += chunk;
		});
		req.on("end", () => {
			let args;
			try {
				args = JSON.parse(raw || "{}");
			} catch (e) {
				return send(res, 400, { error: { message: "Not JSON" } });
			}
			const result = uploads[ACTIONS[rest]](person.name, args);
			return send(res, result.status, result.body);
		});
		return undefined;
	}

	// The Activity log: newest first, filtered by action, searched, a page at a time.
	if (rest === "/ActivityLog") {
		const action = /Action eq '((?:[^']|'')*)'/.exec(url.searchParams.get("$filter") || "");
		const q = (url.searchParams.get("$search") || "").replace(/^"|"$/g, "").trim().toLowerCase();
		const rows = log.slice().sort((a, b) => b.At.localeCompare(a.At) || b.ID.localeCompare(a.ID, undefined, { numeric: true })).filter((e) => (!action || e.Action === action[1].replace(/''/g, "'")) &&
			(!q || [e.By, e.Detail].some((v) => String(v).toLowerCase().includes(q))));
		const skip = Number(url.searchParams.get("$skip")) || 0;
		const top = url.searchParams.has("$top") ? Number(url.searchParams.get("$top")) : rows.length;
		return send(res, 200, { "@odata.count": rows.length, value: rows.slice(skip, skip + top) });
	}

	// Spot check and release: what stands in the way, and the releases themselves.
	if (rest === "/releaseCheck()") {
		const result = releases.check();
		return send(res, result.status, result.body);
	}
	if (rest === "/recentReleases()") {
		const result = releases.recent();
		return send(res, result.status, result.body);
	}
	const RELEASE_ACTIONS = { "/recordSpotCheck": "recordSpotCheck", "/release": "release", "/cancelRelease": "cancelRelease",
		"/emergencyRelease": "emergencyRelease" };
	if (RELEASE_ACTIONS[rest] && req.method === "POST") {
		let raw = "";
		req.on("data", (chunk) => {
			raw += chunk;
		});
		req.on("end", () => {
			let args;
			try {
				args = JSON.parse(raw || "{}");
			} catch (e) {
				return send(res, 400, { error: { message: "Not JSON" } });
			}
			const result = releases[RELEASE_ACTIONS[rest]](person.name, args, admins);
			return send(res, result.status, result.body);
		});
		return undefined;
	}

	// Upload payslips (PDFs and zips, as multipart/form-data). Answers at once; the
	// sorting carries on in the background (currentUpload shows how far it has got).
	if (rest === "/upload" && req.method === "POST") {
		const chunks = [];
		req.on("data", (chunk) => chunks.push(chunk));
		req.on("end", () => {
			if (releases.isScheduled()) {
				return send(res, 409, { error: { message: "A release is waiting to go. Upload once it has gone, or cancel it." } });
			}
			const result = uploads.start(person, files.formFiles(Buffer.concat(chunks), req.headers["content-type"]));
			send(res, result.status, result.body);
		});
		return undefined;
	}

	// Recall released payslips, with a reason. Their owners see "being corrected".
	if (rest === "/recall" && req.method === "POST") {
		let body = "";
		req.on("data", (chunk) => {
			body += chunk;
		});
		req.on("end", () => {
			let args;
			try {
				args = JSON.parse(body || "{}");
			} catch (e) {
				return send(res, 400, { error: { message: "Not JSON" } });
			}
			const reason = String(args.reason || "").trim();
			if (!reason) {
				return send(res, 400, { error: { message: "A reason is needed to recall payslips." } });
			}
			const chosen = payslips.filter((p) => (args.payslips || []).includes(p.ID) && p.Status === "Released");
			chosen.forEach((p) => Object.assign(p, { Status: "Recalled", Reason: reason }));
			record(person.name, "Recalled", chosen.length + " payslip" + (chosen.length === 1 ? "" : "s") + ": " + reason);
			return send(res, 200, { value: JSON.stringify({ recalled: chosen.length }) });
		});
		return undefined;
	}

	return send(res, 404, { error: { message: "Not in the stand-in yet: " + rest } });
});

server.listen(PORT, () => {
	console.log("Payslips stand-in on http://localhost:" + PORT + ROOT + " - signed in as " + currentUser +
		(admins.has(currentUser) ? " (payslip admin)" : ""));
});
