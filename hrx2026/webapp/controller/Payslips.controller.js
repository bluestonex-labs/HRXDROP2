sap.ui.define([
	"sap/ui/core/mvc/Controller",
	"sap/ui/core/Fragment",
	"sap/ui/model/json/JSONModel",
	"sap/m/MessageBox",
	"../model/PayslipService",
	"../model/formatter"
], function (Controller, Fragment, JSONModel, MessageBox, PayslipService, formatter) {
	"use strict";

	// The tabs only a payslip admin has.
	var ADMIN_TABS = ["all", "upload", "log"];

	// A payslip shows "New" for this long after it is released (as leave decisions do).
	var NEW_DAYS = 14;

	var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August",
		"September", "October", "November", "December"];

	// The "download several" choices, in the order the menu lists them.
	var BUNDLES = [
		{ key: "last3", textKey: "psBundleLast3" },
		{ key: "thisYear", textKey: "psBundleThisYear" },
		{ key: "lastYear", textKey: "psBundleLastYear" },
		{ key: "last12", textKey: "psBundleLast12" }
	];

	/**
	 * @param {string} sPeriod "yyyy-MM"
	 * @returns {string} "June 2026"
	 */
	function periodText(sPeriod) {
		var aParts = String(sPeriod).split("-");
		return MONTHS[Number(aParts[1]) - 1] + " " + aParts[0];
	}

	/**
	 * @param {string} sPeriod "yyyy-MM"
	 * @returns {number} the calendar year its financial year (April to March) starts in
	 */
	function fiscalYearOf(sPeriod) {
		var aParts = String(sPeriod).split("-").map(Number);
		return aParts[1] >= 4 ? aParts[0] : aParts[0] - 1;
	}

	/**
	 * Net pay as printed on the payslip, in its own currency: £2,494.37, ₹85,000.00, 9 850,00 zł.
	 * @param {string} sAmount e.g. "2494.37"
	 * @param {string} sCurrency e.g. "GBP"
	 * @returns {string} the amount to show
	 */
	function money(sAmount, sCurrency) {
		var fAmount = parseFloat(sAmount);
		if (isNaN(fAmount)) {
			return "";
		}
		var sLocale = { INR: "en-IN", PLN: "pl-PL" }[sCurrency] || "en-GB";
		try {
			return new Intl.NumberFormat(sLocale, { style: "currency", currency: sCurrency || "GBP" }).format(fAmount);
		} catch (oError) {
			return fAmount.toFixed(2) + " " + (sCurrency || "");
		}
	}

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

			this.getView().setModel(new JSONModel({
				all: [],
				year: null,
				years: [],
				rows: [],
				latest: null,
				corrections: [],
				bundles: []
			}), "ps");

			this.getOwnerComponent().getRouter().getRoute("payslips")
				.attachPatternMatched(this._onRouteMatched, this);
		},

		/**
		 * Every visit asks the payslips service who the user is and whether they are a
		 * payslip admin, so a role given or taken away in the cockpit shows on the next
		 * visit, and reads their payslips afresh. A user who is not an admin is always
		 * put back on My payslips.
		 */
		_onRouteMatched: function () {
			var oViewModel = this.getView().getModel("psView");
			if (!PayslipService.isDeployed()) {
				return;
			}

			oViewModel.setProperty("/busy", true);
			Promise.all([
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
				}.bind(this)),

				PayslipService.myPayslips().then(function (aPayslips) {
					this.getView().getModel("ps").setProperty("/all", aPayslips);
					this._showMine();
				}.bind(this)).catch(function (oError) {
					MessageBox.error(this._text("psErrorMine"), { details: oError.message });
				}.bind(this))
			]).finally(function () {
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

		/* =========================================================== */
		/* My payslips                                                 */
		/* =========================================================== */

		/**
		 * Fills My payslips from the payslips read: the two tiles, the list for the
		 * chosen financial year, the "being corrected" notices and the menu's counts.
		 */
		_showMine: function () {
			var oModel = this.getView().getModel("ps");
			var aAll = oModel.getProperty("/all");
			var aReleased = aAll.filter(function (o) {
				return o.Status === "Released";
			});
			var oNow = new Date();
			var sThisMonth = oNow.getFullYear() + "-" + String(oNow.getMonth() + 1).padStart(2, "0");
			var iThisYear = fiscalYearOf(sThisMonth);

			// The financial years to choose from: this one, and any with a payslip
			var aYears = [iThisYear].concat(aReleased.map(function (o) {
				return fiscalYearOf(o.PayPeriod);
			})).filter(function (iYear, iIndex, aList) {
				return aList.indexOf(iYear) === iIndex;
			}).sort(function (a, b) {
				return b - a;
			});
			var iYear = aYears.indexOf(oModel.getProperty("/year")) !== -1 ? oModel.getProperty("/year") : aYears[0];

			oModel.setProperty("/years", aYears.map(function (iStart) {
				return { key: iStart, text: this._text("psYearOption", [iStart, iStart + 1]) };
			}, this));
			oModel.setProperty("/year", iYear);
			oModel.setProperty("/rows", aReleased.filter(function (o) {
				return fiscalYearOf(o.PayPeriod) === iYear;
			}).map(this._toRow, this));

			// The latest payslip, and the net pay tile: "Net pay this month" once this
			// month's is out, otherwise the month of the latest one
			var oLatest = aReleased[0];
			oModel.setProperty("/latest", oLatest ? {
				ID: oLatest.ID,
				period: periodText(oLatest.PayPeriod),
				paid: this._text("psPaidOn", [formatter.date(oLatest.PayDate)]),
				netLabel: oLatest.PayPeriod === sThisMonth ? this._text("psNetThisMonth") :
					this._text("psNetOf", [periodText(oLatest.PayPeriod)]),
				net: money(oLatest.NetPay, oLatest.Currency),
				netSub: oLatest.PayPeriod === sThisMonth ? this._text("psPaidOn", [formatter.date(oLatest.PayDate)]) :
					this._text("psNotReleasedYet", [periodText(sThisMonth)])
			} : null);

			// A recalled payslip with no corrected one released yet
			oModel.setProperty("/corrections", aAll.filter(function (o) {
				return o.Status === "Recalled";
			}).map(function (o) {
				return { text: this._text("psBeingCorrected", [periodText(o.PayPeriod)]) };
			}, this));

			// How many payslips each "download several" choice holds
			var aPeriods = aReleased.map(function (o) {
				return o.PayPeriod;
			}).filter(function (s, i, a) {
				return a.indexOf(s) === i;
			});
			var mCount = {
				last3: aReleased.filter(function (o) {
					return aPeriods.slice(0, 3).indexOf(o.PayPeriod) !== -1;
				}).length,
				last12: aReleased.filter(function (o) {
					return aPeriods.slice(0, 12).indexOf(o.PayPeriod) !== -1;
				}).length,
				thisYear: aReleased.filter(function (o) {
					return fiscalYearOf(o.PayPeriod) === iThisYear;
				}).length,
				lastYear: aReleased.filter(function (o) {
					return fiscalYearOf(o.PayPeriod) === iThisYear - 1;
				}).length
			};
			oModel.setProperty("/bundles", BUNDLES.map(function (oBundle) {
				var iCount = mCount[oBundle.key];
				return {
					key: oBundle.key,
					text: this._text(oBundle.textKey) + " · " +
						this._text(iCount === 1 ? "psOnePayslip" : "psPayslipCount", [iCount]),
					enabled: iCount > 0
				};
			}, this));
		},

		/**
		 * @param {object} oPayslip a released payslip from the service
		 * @returns {object} its row in the list
		 */
		_toRow: function (oPayslip) {
			var oReleased = new Date(oPayslip.ReleasedAt);
			return {
				ID: oPayslip.ID,
				period: periodText(oPayslip.PayPeriod),
				extra: oPayslip.ExtraLabel || "",
				isNew: !isNaN(oReleased) && Date.now() - oReleased.getTime() < NEW_DAYS * 864e5,
				payDate: formatter.date(oPayslip.PayDate),
				net: money(oPayslip.NetPay, oPayslip.Currency)
			};
		},

		onYearChange: function (oEvent) {
			this.getView().getModel("ps").setProperty("/year", Number(oEvent.getParameter("selectedItem").getKey()));
			this._showMine();
		},

		/**
		 * Opens a payslip in the viewer. The service has already checked that the name
		 * and payroll number on it are the signed-in person's - it returns no other.
		 * @param {sap.ui.base.Event} oEvent the View button's press
		 */
		onViewPayslip: function (oEvent) {
			var sId = oEvent.getSource().data("id");
			var oPayslip = this.getView().getModel("ps").getProperty("/all").filter(function (o) {
				return o.ID === sId;
			})[0];
			if (!oPayslip) {
				return;
			}

			this.getView().setModel(new JSONModel({
				ID: sId,
				title: periodText(oPayslip.PayPeriod) + (oPayslip.ExtraLabel ? " (" + oPayslip.ExtraLabel + ")" : ""),
				checked: this._text("psCheckedForYou", [oPayslip.NameRead, oPayslip.NumberRead]),
				url: PayslipService.payslipUrl(sId)
			}), "psViewer");
			this._viewer().then(function (oDialog) {
				oDialog.open();
			});
		},

		onViewerError: function () {
			this.onCloseViewer();
			MessageBox.error(this._text("psErrorOpen"));
		},

		onDownloadViewed: function () {
			this._download(this.getView().getModel("psViewer").getProperty("/ID"));
		},

		onCloseViewer: function () {
			this._viewer().then(function (oDialog) {
				oDialog.close();
			});
		},

		onViewerClosed: function () {
			// The payslip is personal: take it off the page as soon as the viewer closes.
			this.getView().getModel("psViewer").setProperty("/url", "");
		},

		onDownloadPayslip: function (oEvent) {
			this._download(oEvent.getSource().data("id"));
		},

		onOpenBundleMenu: function (oEvent) {
			var oButton = oEvent.getSource();
			if (!this._pBundleMenu) {
				this._pBundleMenu = Fragment.load({
					id: this.getView().getId(),
					name: "bsx.hrx.hrx2026.fragment.PayslipBundleMenu",
					controller: this
				}).then(function (oMenu) {
					this.getView().addDependent(oMenu);
					return oMenu;
				}.bind(this));
			}
			this._pBundleMenu.then(function (oMenu) {
				oMenu.openBy(oButton);
			});
		},

		onDownloadBundle: function (oEvent) {
			var oViewModel = this.getView().getModel("psView");
			oViewModel.setProperty("/busy", true);
			PayslipService.bundleFile(oEvent.getParameter("item").data("kind")).then(this._save.bind(this)).catch(function (oError) {
				MessageBox.error(this._text("psErrorDownload"), { details: oError.message });
			}.bind(this)).finally(function () {
				oViewModel.setProperty("/busy", false);
			});
		},

		/* =========================================================== */
		/* helpers                                                     */
		/* =========================================================== */

		/**
		 * Saves one payslip, under the name the service gives it.
		 * @param {string} sId the payslip's ID
		 */
		_download: function (sId) {
			var oViewModel = this.getView().getModel("psView");
			oViewModel.setProperty("/busy", true);
			PayslipService.payslipFile(sId).then(this._save.bind(this)).catch(function (oError) {
				MessageBox.error(this._text("psErrorDownload"), { details: oError.message });
			}.bind(this)).finally(function () {
				oViewModel.setProperty("/busy", false);
			});
		},

		/**
		 * Hands a file to the browser to save, under the name the service gave it.
		 * @param {{blob: Blob, fileName: string}} oFile the file
		 */
		_save: function (oFile) {
			var sUrl = URL.createObjectURL(oFile.blob);
			var oLink = document.createElement("a");
			oLink.href = sUrl;
			oLink.download = oFile.fileName;
			document.body.appendChild(oLink);
			oLink.click();
			document.body.removeChild(oLink);
			setTimeout(function () {
				URL.revokeObjectURL(sUrl);
			}, 1000);
		},

		_viewer: function () {
			if (!this._pViewer) {
				this._pViewer = Fragment.load({
					id: this.getView().getId(),
					name: "bsx.hrx.hrx2026.fragment.PayslipViewer",
					controller: this
				}).then(function (oDialog) {
					this.getView().addDependent(oDialog);
					return oDialog;
				}.bind(this));
			}
			return this._pViewer;
		},

		_text: function (sKey, aArgs) {
			return this.getOwnerComponent().getModel("i18n").getResourceBundle().getText(sKey, aArgs);
		}
	});
});
