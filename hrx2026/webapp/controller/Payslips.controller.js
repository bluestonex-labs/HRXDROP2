sap.ui.define([
	"sap/ui/core/mvc/Controller",
	"sap/ui/model/json/JSONModel",
	"sap/m/MessageBox",
	"../model/PayslipService"
], function (Controller, JSONModel, MessageBox, PayslipService) {
	"use strict";

	// The tabs only a payslip admin has.
	var ADMIN_TABS = ["all", "upload", "log"];

	return Controller.extend("bsx.hrx.hrx2026.controller.Payslips", {

		onInit: function () {
			this.getView().setModel(new JSONModel({
				busy: false,
				tab: "mine",
				tabTitle: "",
				// From the payslips service (myAccess), never from the app's own lists:
				// the Payslip admin role is assigned in the BTP cockpit.
				isPayslipAdmin: false
			}), "psView");

			this.getOwnerComponent().getRouter().getRoute("payslips")
				.attachPatternMatched(this._onRouteMatched, this);
		},

		/**
		 * Every visit asks the payslips service who the user is and whether they are a
		 * payslip admin, so a role given or taken away in the cockpit shows on the next
		 * visit. A user who is not an admin is always put back on My payslips.
		 */
		_onRouteMatched: function () {
			var oViewModel = this.getView().getModel("psView");
			if (!PayslipService.isDeployed()) {
				return;
			}

			oViewModel.setProperty("/busy", true);
			PayslipService.myAccess().then(function (oAccess) {
				var bAdmin = !!(oAccess && oAccess.isPayslipAdmin);
				oViewModel.setProperty("/isPayslipAdmin", bAdmin);
				if (!bAdmin) {
					oViewModel.setProperty("/tab", "mine");
				}
			}).catch(function (oError) {
				oViewModel.setProperty("/isPayslipAdmin", false);
				oViewModel.setProperty("/tab", "mine");
				MessageBox.error(this._text("psErrorAccess"), { details: oError.message });
			}.bind(this)).finally(function () {
				oViewModel.setProperty("/busy", false);
			});
		},

		onTabSelect: function (oEvent) {
			var oViewModel = this.getView().getModel("psView");
			var sKey = oEvent.getParameter("key");
			var bAllowed = sKey === "mine" || (oViewModel.getProperty("/isPayslipAdmin") && ADMIN_TABS.indexOf(sKey) !== -1);

			oViewModel.setProperty("/tab", bAllowed ? sKey : "mine");
			oViewModel.setProperty("/tabTitle", oEvent.getParameter("item").getText());
		},

		_text: function (sKey, aArgs) {
			return this.getOwnerComponent().getModel("i18n").getResourceBundle().getText(sKey, aArgs);
		}
	});
});
