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
		}
	};
});
