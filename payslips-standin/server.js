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

const PORT = Number(process.env.PORT) || 4005;
const ROOT = "/payslips";

/* ── made-up people (names and numbers are invented) ── */
const PEOPLE = [
	{ email: "helen.marsh@example.test", employeeId: "T1001", name: "Helen Marsh", office: "Oswestry" },
	{ email: "sam.evans@example.test", employeeId: "T1002", name: "Sam Evans", office: "Oswestry" },
	{ email: "oliver.grant@example.test", employeeId: "T1003", name: "Oliver Grant", office: "Apphaus" },
	{ email: "megan.price@example.test", employeeId: "T1004", name: "Megan Price", office: "Oswestry" },
	{ email: "rohan.deshmukh@example.test", employeeId: "T1005", name: "Rohan Deshmukh", office: "Aurangabad" },
	{ email: "anna.nowak@example.test", employeeId: "T1006", name: "Anna Nowak", office: "Poland" }
];

// The payslip admins: on the real service this is the PayslipAdmin role from the BTP
// cockpit. Here it is a list, changed with /standin/signin?admin=true|false.
const admins = new Set(["sam.evans@example.test"]);

let currentUser = process.env.STANDIN_USER || "helen.marsh@example.test";

/* ── the service's $metadata: just enough for the app to see the service is there ── */
const METADATA = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="PayslipService" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityContainer Name="EntityContainer">
        <EntitySet Name="MyPayslips" EntityType="PayslipService.MyPayslips"/>
        <FunctionImport Name="myAccess" Function="PayslipService.myAccess"/>
      </EntityContainer>
      <EntityType Name="MyPayslips">
        <Key><PropertyRef Name="ID"/></Key>
        <Property Name="ID" Type="Edm.Guid" Nullable="false"/>
      </EntityType>
      <Function Name="myAccess"><ReturnType Type="Edm.String"/></Function>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

/* ── helpers ── */
function send(res, status, body, type) {
	const isText = typeof body === "string";
	res.writeHead(status, {
		"Content-Type": type || (isText ? "text/plain; charset=utf-8" : "application/json"),
		// Payslip answers are personal: never kept by the browser or anything between
		"Cache-Control": "no-store",
		"X-CSRF-Token": "standin-token"
	});
	res.end(isText ? body : JSON.stringify(body));
}

function me() {
	return PEOPLE.find((p) => p.email === currentUser) || null;
}

/* ── the server ── */
const server = http.createServer((req, res) => {
	const url = new URL(req.url, "http://localhost");
	const path = url.pathname;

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

	// The caller's own released payslips. Filled in from stage 1.
	if (rest === "/MyPayslips") {
		return send(res, 200, { value: [] });
	}

	return send(res, 404, { error: { message: "Not in the stand-in yet: " + rest } });
});

server.listen(PORT, () => {
	console.log("Payslips stand-in on http://localhost:" + PORT + ROOT + " - signed in as " + currentUser +
		(admins.has(currentUser) ? " (payslip admin)" : ""));
});
