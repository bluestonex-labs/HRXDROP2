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
	{ email: "anna.nowak@example.test", employeeId: "T1006", name: "Anna Nowak", nameOnPayslip: "NOWAK Anna", payroll: "PL207", office: "Poland", currency: "PLN", net: 9850 }
];

// The payslip admins: on the real service this is the PayslipAdmin role from the BTP
// cockpit. Here it is a list, changed with /standin/signin?admin=true|false.
const admins = new Set(["sam.evans@example.test"]);

let currentUser = process.env.STANDIN_USER || "helen.marsh@example.test";

/* ── dummy payslips: April 2025 to November 2026 for everyone ── */
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function pad(n) {
	return String(n).padStart(2, "0");
}

// Pay day: the 26th, or the closest working day before it (weekends only here; the
// real service also uses each office's bank holidays).
function payDateOf(period) {
	const [y, m] = period.split("-").map(Number);
	const d = new Date(Date.UTC(y, m - 1, 26));
	while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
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
		NameRead: person.nameOnPayslip,
		NumberRead: person.payroll
	});
}

PEOPLE.forEach((person) => {
	for (let y = 2025, m = 4; y < 2026 || m <= 11; m === 12 ? (y++, m = 1) : m++) {
		addPayslip(person, y + "-" + pad(m));
	}
});
// Helen has a December bonus payslip, and her October 2026 payslip has been recalled
// and not yet replaced, so her page shows "being corrected".
addPayslip(PEOPLE[0], "2025-12", { label: "Bonus", payDate: "2025-12-19", net: 850 });
payslips.find((p) => p.email === "helen.marsh@example.test" && p.PayPeriod === "2026-10").Status = "Recalled";

/* ── what the caller may see ── */

// Released payslips, and recalled ones with no released payslip for that month yet
// (shown only as "being corrected", without the amount or the file).
function myPayslips(email) {
	const mine = payslips.filter((p) => p.email === email);
	return mine.filter((p) => p.Status === "Released" || (p.Status === "Recalled" &&
		!mine.some((q) => q.Status === "Released" && q.PayPeriod === p.PayPeriod))).map((p) => {
		const out = Object.assign({}, p);
		delete out.email;
		if (p.Status !== "Released") {
			out.NetPay = null;
			out.Currency = null;
			out.NameRead = null;
			out.NumberRead = null;
		}
		return out;
	}).sort((a, b) => (b.PayDate + b.ExtraLabel).localeCompare(a.PayDate + a.ExtraLabel));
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

/* ── the service's $metadata: just enough for the app to see the service is there ── */
const METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="PayslipService" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityContainer Name="EntityContainer">
        <EntitySet Name="MyPayslips" EntityType="PayslipService.MyPayslips"/>
        <FunctionImport Name="myAccess" Function="PayslipService.myAccess"/>
        <FunctionImport Name="downloadBundle" Function="PayslipService.downloadBundle"/>
      </EntityContainer>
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

	return send(res, 404, { error: { message: "Not in the stand-in yet: " + rest } });
});

server.listen(PORT, () => {
	console.log("Payslips stand-in on http://localhost:" + PORT + ROOT + " - signed in as " + currentUser +
		(admins.has(currentUser) ? " (payslip admin)" : ""));
});
