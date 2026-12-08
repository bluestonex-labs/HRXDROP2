sap.ui.define([
	"./Hrx"
], function (Hrx) {
	"use strict";

	/*
	 * The payslips service (OData V4, CAP): a service of its own, separate from /hrx,
	 * because payslips are only for their owner and the payslip admins. The service
	 * checks that on every call - the app hiding tabs is only tidiness.
	 *
	 * Deployed, /payslips goes through the same "hrxservice" destination as /hrx
	 * (xs-app.json). Locally, ui5.yaml sends it to the stand-in in payslips-standin/.
	 *
	 * The names here are the ones proposed in the HRX Payslip Design Plan, section 6.
	 * The real service is still to be built: change them here if it ends up different.
	 */
	var ROOT = new URL(
		sap.ui.require.toUrl("bsx/hrx/hrx2026") + "/payslips",
		document.baseURI
	).href;

	var bDeployed = false;
	var pLoad = null;

	/**
	 * @param {object} oParams query options; empty ones are left out
	 * @returns {string} "?$filter=...&..." or ""
	 */
	function queryString(oParams) {
		var aParts = Object.keys(oParams).filter(function (sKey) {
			return oParams[sKey] !== undefined && oParams[sKey] !== null && oParams[sKey] !== "";
		}).map(function (sKey) {
			return sKey + "=" + encodeURIComponent(oParams[sKey]);
		});
		return aParts.length ? "?" + aParts.join("&") : "";
	}

	/**
	 * Fetches a file (a PDF or a zip) from the service, with the name the service gives
	 * it. Files are not JSON, so this does not go through Hrx.request; a timed-out
	 * sign-in answers with the sign-in page (HTML), which is reported as an error.
	 * @param {string} sUrl the file's address
	 * @returns {Promise<{blob: Blob, fileName: string}>} the file
	 */
	function getFile(sUrl) {
		return fetch(sUrl, { credentials: "same-origin" }).then(function (oResponse) {
			var sType = oResponse.headers.get("Content-Type") || "";
			if (!oResponse.ok || sType.indexOf("text/html") !== -1) {
				return oResponse.text().then(function (sBody) {
					var sMessage = oResponse.status === 401 || sType.indexOf("text/html") !== -1 ?
						"Your sign-in has timed out. Reload the page to sign in again." : oResponse.statusText;
					try {
						sMessage = JSON.parse(sBody).error.message || sMessage;
					} catch (oError) {
						// not JSON - keep the message above
					}
					throw new Error(sMessage);
				});
			}
			var sDisposition = oResponse.headers.get("Content-Disposition") || "";
			var aName = /filename\*=UTF-8''([^;]+)/i.exec(sDisposition) || /filename="?([^";]+)"?/i.exec(sDisposition);
			return oResponse.blob().then(function (oBlob) {
				return { blob: oBlob, fileName: aName ? decodeURIComponent(aName[1]) : "payslip" };
			});
		});
	}

	return {

		ROOT: ROOT,

		/**
		 * Whether the payslips service is there, from its $metadata - read once, at
		 * start-up (HrxServices.load). Never rejects: when it cannot be read, the
		 * service counts as not deployed and the Payslips page stays out of the menu.
		 * @returns {Promise<void>} settles once known
		 */
		load: function () {
			if (!pLoad) {
				pLoad = fetch(ROOT + "/$metadata", { credentials: "same-origin" }).then(function (oResponse) {
					var sType = oResponse.headers.get("Content-Type") || "";
					// A sign-in page or a missing route answers with HTML, not metadata.
					bDeployed = oResponse.ok && sType.indexOf("xml") !== -1;
				}).catch(function () {
					bDeployed = false;
				});
			}
			return pLoad;
		},

		/**
		 * @returns {boolean} true when the payslips service is deployed
		 */
		isDeployed: function () {
			return bDeployed;
		},

		/**
		 * Who is signed in, as the payslips service sees them, and whether they hold
		 * the Payslip admin role from the BTP cockpit.
		 * @returns {Promise<{employeeId: string, name: string, isPayslipAdmin: boolean}>} the caller
		 */
		myAccess: function () {
			return Hrx.request(ROOT + "/myAccess()").then(Hrx._unwrap);
		},

		/**
		 * The signed-in person's own payslips - the service returns nobody else's. Each:
		 * ID, PayPeriod ("yyyy-MM"), PayDate, NetPay and Currency (as printed on the
		 * payslip), ExtraLabel ("Bonus", "Correction", "Other" or ""), Status
		 * ("Released", or "Recalled" while a corrected one is awaited - then without
		 * the amount), ReleasedAt, and the NameRead and NumberRead it was checked by.
		 * @returns {Promise<Array<object>>} the payslips, newest first
		 */
		myPayslips: function () {
			return Hrx.request(ROOT + "/MyPayslips").then(function (oJson) {
				return (oJson && oJson.value) || [];
			});
		},

		/**
		 * The address of one of the signed-in person's payslips, for the PDF viewer.
		 * It is not a shareable link: the service checks the sign-in and that the
		 * payslip is theirs every time it is asked, and tells the browser not to keep it.
		 * @param {string} sId the payslip's ID
		 * @returns {string} the address
		 */
		payslipUrl: function (sId) {
			return ROOT + "/MyPayslips(" + sId + ")/content";
		},

		/**
		 * One of the signed-in person's payslips, as a PDF. The service checks again
		 * that it is theirs before returning it.
		 * @param {string} sId the payslip's ID
		 * @returns {Promise<{blob: Blob, fileName: string}>} the file
		 */
		payslipFile: function (sId) {
			return getFile(this.payslipUrl(sId));
		},

		/**
		 * Several of the signed-in person's payslips as one zip.
		 * @param {string} sKind "last3", "thisYear", "lastYear" or "last12"
		 * @returns {Promise<{blob: Blob, fileName: string}>} the file
		 */
		bundleFile: function (sKind) {
			return getFile(ROOT + "/downloadBundle(kind='" + sKind + "')");
		},

		/* ---- payslip admins only: the service refuses everyone else ---- */

		/**
		 * This month's pay run at a glance.
		 * @returns {Promise<object>} runPeriod ("yyyy-MM"), needsAttention, ready,
		 * releasedForRun, activePeople, missingForRun, offices and years (financial
		 * years with payslips, newest first)
		 */
		adminSummary: function () {
			return Hrx.request(ROOT + "/adminSummary()").then(Hrx._unwrap);
		},

		/**
		 * A page of everyone's payslips. Each: ID, EmployeeID, EmployeeName,
		 * EmployeeNumber, Office, CanSignIn, PayPeriod, PayDate, NetPay, Currency,
		 * ExtraLabel, Status, Reason, ReleasedAt, ReleasedBy, NameRead, NumberRead.
		 * @param {object} oQuery filter (OData $filter), search, skip and top
		 * @returns {Promise<{rows: Array<object>, count: number}>} the page and how many match in all
		 */
		listPayslips: function (oQuery) {
			return Hrx.request(ROOT + "/Payslips" + queryString({
				$filter: oQuery.filter,
				$search: oQuery.search,
				$skip: oQuery.skip,
				$top: oQuery.top,
				$count: "true"
			})).then(function (oJson) {
				return { rows: oJson.value || [], count: oJson["@odata.count"] || 0 };
			});
		},

		/**
		 * A page of the Activity log (payslip admins), newest first. It is add-only:
		 * the service offers no way to change or remove an entry.
		 * @param {object} oQuery action (one action only, or "" for all), search (who or details), skip and top
		 * @returns {Promise<{rows: Array<{ID: string, At: string, By: string, Action: string, Detail: string}>, count: number}>} the page and how many match
		 */
		activityLog: function (oQuery) {
			return Hrx.request(ROOT + "/ActivityLog" + queryString({
				$filter: oQuery.action ? "Action eq '" + oQuery.action.replace(/'/g, "''") + "'" : "",
				$search: oQuery.search,
				$skip: oQuery.skip,
				$top: oQuery.top,
				$count: "true"
			})).then(function (oJson) {
				return { rows: oJson.value || [], count: oJson["@odata.count"] || 0 };
			});
		},

		/**
		 * @param {string} sFilter an OData $filter
		 * @param {string} [sSearch] search text
		 * @returns {Promise<number>} how many payslips match
		 */
		countPayslips: function (sFilter, sSearch) {
			return Hrx.request(ROOT + "/Payslips/$count" + queryString({ $filter: sFilter, $search: sSearch })).then(Number);
		},

		/**
		 * The IDs of every payslip that matches, not just the page on screen - for
		 * "Select all".
		 * @param {string} sFilter an OData $filter
		 * @param {string} [sSearch] search text
		 * @returns {Promise<Array<string>>} the IDs
		 */
		payslipIds: function (sFilter, sSearch) {
			return Hrx.request(ROOT + "/Payslips" + queryString({ $filter: sFilter, $search: sSearch, $select: "ID" })).then(function (oJson) {
				return (oJson.value || []).map(function (o) {
					return o.ID;
				});
			});
		},

		/**
		 * The address of anyone's payslip, for a payslip admin's viewer. The service
		 * records every opening in the activity log.
		 * @param {string} sId the payslip's ID
		 * @returns {string} the address
		 */
		adminPayslipUrl: function (sId) {
			return ROOT + "/Payslips(" + sId + ")/content";
		},

		/**
		 * Anyone's payslip as a file, for a payslip admin (recorded, as a view is).
		 * @param {string} sId the payslip's ID
		 * @returns {Promise<{blob: Blob, fileName: string}>} the file
		 */
		adminPayslipFile: function (sId) {
			return getFile(this.adminPayslipUrl(sId));
		},

		/**
		 * Sends payslips (PDFs, or zips of them) to be sorted. The service answers at
		 * once and sorts in the background, one file at a time; currentUpload() says
		 * how far it has got. It refuses while anyone else's upload is being sorted,
		 * saying whose.
		 * @param {Array<File>} aFiles the files chosen or dropped
		 * @returns {Promise<object>} the upload, as currentUpload() describes it
		 */
		upload: function (aFiles) {
			var oForm = new FormData();
			aFiles.forEach(function (oFile) {
				oForm.append("files", oFile, oFile.name);
			});
			return Hrx.request(ROOT + "/upload", { method: "POST", body: oForm }).then(Hrx._unwrap);
		},

		/**
		 * The upload being sorted now, or the most recent one: ID, ByName, IsMine,
		 * StartedAt, State ("Sorting" or "Done"), Total, Sorted, and once done its
		 * Summary - sorted, matched, attention, periods, nothingFor, cannotSignIn
		 * and ignored (name and reason). Kept by the service, so the page can pick it
		 * up again after a reload or a session timeout.
		 * @returns {Promise<object|null>} the upload, or null when there has been none
		 */
		currentUpload: function () {
			return Hrx.request(ROOT + "/currentUpload()").then(Hrx._unwrap);
		},

		/**
		 * Everyone a payslip can be sorted to, for the "who is this for" picker.
		 * @returns {Promise<Array<object>>} EmployeeID, Name, Number, Office, CanSignIn - by name
		 */
		people: function () {
			return Hrx.request(ROOT + "/people()").then(Hrx._unwrap);
		},

		/**
		 * Who has no payslip for this month's pay run.
		 * @returns {Promise<{period: string, people: Array<object>}>} each person: EmployeeID,
		 * Name, Number, Office and NotExpected (Reason, Note, By) when marked as needing none
		 */
		missingPeople: function () {
			return Hrx.request(ROOT + "/missingPeople()").then(Hrx._unwrap);
		},

		/**
		 * Fixes a payslip that needs a person: who it is for, the month, and for a second
		 * payslip in a month whether it is an extra one or replaces the first. It becomes
		 * ready to release.
		 * @param {object} oFix payslip (ID), employee (EmployeeID), period ("yyyy-MM"),
		 * mode ("extra" or "replace", for a duplicate) and extraLabel (Bonus, Correction, Other)
		 * @returns {Promise} settles once fixed
		 */
		resolve: function (oFix) {
			return this._post("resolve", oFix);
		},

		/**
		 * @param {string} sId the payslip
		 * @param {string} sReason why it is rejected (kept in the record)
		 * @returns {Promise} settles once rejected
		 */
		reject: function (sId, sReason) {
			return this._post("reject", { payslip: sId, reason: sReason });
		},

		/**
		 * Records that a payslip for someone who cannot sign in has been sent to them
		 * outside HRX.
		 * @param {string} sId the payslip
		 * @returns {Promise} settles once recorded
		 */
		markSent: function (sId) {
			return this._post("markSent", { payslip: sId });
		},

		/**
		 * Reads a payslip again, after its reading failed.
		 * @param {string} sId the payslip
		 * @returns {Promise<{status: string, reason: string}>} how it came out
		 */
		retry: function (sId) {
			return this._post("retry", { payslip: sId });
		},

		/**
		 * @param {object} oMark employee, period, reason and note
		 * @returns {Promise} settles once marked as needing no payslip for that pay run
		 */
		markNotExpected: function (oMark) {
			return this._post("markNotExpected", oMark);
		},

		/**
		 * @param {string} sEmployee the person
		 * @param {string} sPeriod the pay run, "yyyy-MM"
		 * @returns {Promise} settles once they are expected again
		 */
		undoNotExpected: function (sEmployee, sPeriod) {
			return this._post("undoNotExpected", { employee: sEmployee, period: sPeriod });
		},

		/**
		 * What stands between the matched payslips and release: exceptions, people with
		 * no payslip, the spot check (which payslips to check, and how far it has got),
		 * and any release already waiting to go.
		 * @returns {Promise<object>} ready, spot, blockers, canRelease, canEmergency, notCovered, payDay, scheduled, history
		 */
		releaseCheck: function () {
			return Hrx.request(ROOT + "/releaseCheck()").then(Hrx._unwrap);
		},

		/**
		 * @param {string} sId a payslip picked for the spot check
		 * @param {string} sResult "pass" (right person) or "fail" (wrong person)
		 * @returns {Promise<object>} the release check afterwards
		 */
		recordSpotCheck: function (sId, sResult) {
			return this._post("recordSpotCheck", { payslip: sId, result: sResult });
		},

		/**
		 * @param {string} sMode "in15" (in 15 minutes), "now", "payday" (pay day at 09:00) or "pilot" (payslip admins only)
		 * @returns {Promise<{ID: string, State: string, ScheduledFor: string, Count: number}>} the release
		 */
		release: function (sMode) {
			return this._post("release", { mode: sMode, checked: true });
		},

		/**
		 * @param {string} sRelease a release waiting to go
		 * @returns {Promise} settles once cancelled (its payslips are ready again)
		 */
		cancelRelease: function (sRelease) {
			return this._post("cancelRelease", { release: sRelease });
		},

		/**
		 * Releases only the payslips that are in order, with a reason. Other payslip
		 * admins are told, and it is recorded.
		 * @param {string} sReason why (at least 10 characters)
		 * @returns {Promise<{ID: string, Count: number}>} the release
		 */
		emergencyRelease: function (sReason) {
			return this._post("emergencyRelease", { reason: sReason, understood: true });
		},

		/**
		 * @returns {Promise<Array<object>>} the last 10 releases: ID, At, ByName, Mode, Count, Periods, State, Emergency
		 */
		recentReleases: function () {
			return Hrx.request(ROOT + "/recentReleases()").then(Hrx._unwrap);
		},

		/**
		 * The answer for payslips held because their month has already been released.
		 * @param {string} sPeriod the month, "yyyy-MM"
		 * @param {boolean} bAdd true to add them (ready for the next release), false to reject them
		 * @returns {Promise<{count: number}>} how many were added or rejected
		 */
		confirmReleasedMonth: function (sPeriod, bAdd) {
			return this._post("confirmReleasedMonth", { period: sPeriod, add: bAdd });
		},

		_post: function (sAction, oBody) {
			return Hrx.request(ROOT + "/" + sAction, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(oBody)
			}).then(Hrx._unwrap);
		},

		/**
		 * Hides released payslips from their owners at once, with a reason (kept in the
		 * record; the owner is only told it is being corrected).
		 * @param {Array<string>} aIds the payslips
		 * @param {string} sReason why
		 * @returns {Promise<{recalled: number}>} how many were recalled
		 */
		recall: function (aIds, sReason) {
			return Hrx.request(ROOT + "/recall", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ payslips: aIds, reason: sReason })
			}).then(Hrx._unwrap);
		}
	};
});
