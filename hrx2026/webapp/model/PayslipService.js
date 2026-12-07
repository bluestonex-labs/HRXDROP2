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
		}
	};
});
