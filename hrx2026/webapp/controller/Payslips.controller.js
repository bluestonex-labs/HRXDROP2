sap.ui.define([
	"sap/ui/core/mvc/Controller",
	"sap/ui/core/Fragment",
	"sap/ui/model/json/JSONModel",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"../model/PayslipService",
	"../model/formatter"
], function (Controller, Fragment, JSONModel, MessageBox, MessageToast, PayslipService, formatter) {
	"use strict";

	// The tabs only a payslip admin has.
	var ADMIN_TABS = ["all", "upload", "log"];

	// A payslip shows "New" for this long after it is released (as leave decisions do).
	var NEW_DAYS = 14;

	var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August",
		"September", "October", "November", "December"];

	// While an upload is being sorted, its progress is read this often.
	var POLL_MS = 1000;

	// Files bigger than these are refused before they are sent (the plan's limits;
	// the service checks again, and also limits what a zip may unpack to).
	var MAX_PDF_BYTES = 5 * 1024 * 1024;
	var MAX_ZIP_BYTES = 50 * 1024 * 1024;

	// All payslips loads this many at a time ("Show more" fetches the next lot).
	var PAGE_SIZE = 25;

	// The status filters on All payslips: what each shows, as an OData condition.
	var STATUS_FILTERS = [
		{ key: "", textKey: "psFilterAll", filter: "" },
		{ key: "attention", textKey: "psFilterAttention", filter: "(Status eq 'NeedsAttention' or Status eq 'Held')" },
		{ key: "ready", textKey: "psFilterReady", filter: "(Status eq 'Ready' or Status eq 'Scheduled')" },
		{ key: "released", textKey: "psFilterReleased", filter: "(Status eq 'Released')" },
		{ key: "recalled", textKey: "psFilterRecalled", filter: "(Status eq 'Recalled')" },
		{ key: "manual", textKey: "psFilterManual", filter: "(Status eq 'SendAnotherWay' or Status eq 'Sent')" },
		{ key: "rejected", textKey: "psFilterRejected", filter: "(Status eq 'Rejected')" }
	];

	// The actions the Activity log can be filtered to, and how each is shown (as in the
	// prototype: amber for what went wrong or was taken back, green for what went out)
	var LOG_ACTIONS = {
		"Uploaded": "Information",
		"Fixed": "Information",
		"Rejected": "Warning",
		"Not expected": "Information",
		"Expected again": "Information",
		"Sent another way": "Success",
		"Added to a released month": "Information",
		"Not added to a released month": "Warning",
		"Spot check passed": "Success",
		"Spot check failed": "Warning",
		"Release scheduled": "Information",
		"Release cancelled": "Information",
		"Released": "Success",
		"Pilot release": "Success",
		"Emergency release": "Warning",
		"Recalled": "Warning",
		"Viewed": "Information"
	};

	// The reasons a person can need no payslip for a pay run (plan, D5)
	var NOT_EXPECTED_REASONS = ["psNeUnpaid", "psNeStarter", "psNeLeft", "psNeNotOnPayroll", "psNeOther"];

	// How each status is shown: its text and its colour (ObjectStatus state).
	var STATUS_LOOK = {
		NeedsAttention: { textKey: "psStatusAttention", state: "Warning" },
		Held: { textKey: "psStatusHeld", state: "Warning" },
		Ready: { textKey: "psStatusReady", state: "Information" },
		Scheduled: { textKey: "psStatusScheduled", state: "Information" },
		Released: { textKey: "psStatusReleased", state: "Success" },
		Recalled: { textKey: "psStatusRecalled", state: "Error" },
		SendAnotherWay: { textKey: "psStatusManual", state: "Warning" },
		Sent: { textKey: "psStatusSent", state: "Success" },
		Rejected: { textKey: "psStatusRejected", state: "None" }
	};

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

			// All payslips (payslip admins): the filters, the page loaded so far and the
			// payslips ticked for recall (by ID, so ticks survive "Show more").
			this.getView().setModel(new JSONModel({
				summary: null,
				tiles: [],
				offices: [],
				periods: [],
				search: "",
				// "" for all months, "fy:2026" for a whole financial year, "2026-12" for one month
				period: "",
				office: "",
				status: "",
				filters: [],
				rows: [],
				total: 0,
				releasedTotal: 0,
				picked: {},
				pickedCount: 0,
				allPicked: false,
				recallReason: "",
				// Set from Recent releases: only the payslips of that release
				release: "",
				releaseText: ""
			}), "adm");

			// Upload and release (payslip admins): the pay-day banner, the upload being
			// sorted (its progress) and, once sorted, its summary.
			this.getView().setModel(new JSONModel({
				banner: "",
				locked: false,
				lockText: "",
				sorting: false,
				progress: 0,
				progressText: "",
				summary: null
			}), "up");

			// Fixing what needs a person: the queue, the payslip being fixed (sel) and the
			// choices made for it (form), and who has nothing for this month's pay run.
			this.getView().setModel(new JSONModel({
				items: [],
				selectedId: "",
				sel: null,
				people: [],
				months: [],
				form: { employee: "", period: "", mode: "", extraLabel: "Bonus" },
				missing: [],
				missingTitle: "",
				period: "",
				rejectReason: "",
				ne: { employee: "", name: "", reason: "", note: "" },
				neReasons: [],
				// Payslips held because their month has already been released, one line per month
				held: []
			}), "fix");

			// The Activity log: the entries loaded so far, how many match, and the filters
			this.getView().setModel(new JSONModel({
				rows: [],
				total: 0,
				totalText: "",
				search: "",
				action: "",
				actions: [{ key: "", text: this._text("psLogAllActions") }].concat(Object.keys(LOG_ACTIONS).map(function (sAction) {
					return { key: sAction, text: sAction };
				}))
			}), "log");

			// Spot check and release: what is ready, the payslips picked for the spot check,
			// what stands in the way, the release chosen, and the recent releases.
			this.getView().setModel(new JSONModel({
				check: null,
				ready: 0,
				readyText: "",
				picks: [],
				spotText: "",
				blockers: [],
				history: "",
				checked: false,
				mode: "in15",
				modes: [],
				scheduled: null,
				scheduledText: "",
				recent: [],
				emergency: { reason: "", understood: false, problems: [], notCovered: "" }
			}), "rel");

			this.getOwnerComponent().getRouter().getRoute("payslips")
				.attachPatternMatched(this._onRouteMatched, this);
			// Leaving the page stops reading an upload's progress (it carries on in the
			// service, and is picked up again on return)
			this.getOwnerComponent().getRouter().attachRouteMatched(function (oEvent) {
				if (oEvent.getParameter("name") !== "payslips") {
					this._stopPolling();
				}
			}, this);
		},

		onAfterRendering: function () {
			// Dropping files on the upload box. Wired once, on the box's own element.
			var oDrop = this.byId("payslipDropZone");
			if (oDrop && !this._bDropWired) {
				this._bDropWired = true;
				oDrop.attachBrowserEvent("dragover", function (oEvent) {
					oEvent.preventDefault();
					oDrop.addStyleClass("hrxPsDropOver");
				});
				oDrop.attachBrowserEvent("dragleave", function () {
					oDrop.removeStyleClass("hrxPsDropOver");
				});
				oDrop.attachBrowserEvent("drop", function (oEvent) {
					oEvent.preventDefault();
					oDrop.removeStyleClass("hrxPsDropOver");
					var oTransfer = oEvent.originalEvent && oEvent.originalEvent.dataTransfer;
					this._startUpload(Array.prototype.slice.call((oTransfer && oTransfer.files) || []));
				}, this);
			}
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
					// The top bar's "Upload payslips" is for payslip admins only (App.view)
					this.getOwnerComponent().getModel("app").setProperty("/payslipAdmin", bAdmin);
					if (!bAdmin) {
						oViewModel.setProperty("/tab", "mine");
					} else if (oViewModel.getProperty("/tab") === "upload") {
						this._loadUpload();
					} else if (oViewModel.getProperty("/tab") === "log") {
						this._loadLog(false);
					}
				}.bind(this)).catch(function (oError) {
					this.getOwnerComponent().getModel("app").setProperty("/payslipAdmin", false);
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
			if (bAllowed && sKey === "all") {
				this.getView().getModel("adm").setProperty("/release", "");
				this._loadAll();
			}
			if (bAllowed && sKey === "log") {
				this._loadLog(false);
			}
			if (bAllowed && sKey === "upload") {
				this._loadUpload();
			} else {
				this._stopPolling();
			}
		},

		/**
		 * The top bar's "Upload payslips" (payslip admins only): opens Upload and
		 * release and the file chooser.
		 */
		onPageAction: function () {
			var oViewModel = this.getView().getModel("psView");
			if (!oViewModel.getProperty("/isPayslipAdmin")) {
				return;
			}
			oViewModel.setProperty("/tab", "upload");
			oViewModel.setProperty("/tabTitle", this._text("psTabUpload"));
			this._loadUpload();
			var oChooser = this.byId("payslipFileChooser");
			if (oChooser && !this.getView().getModel("up").getProperty("/locked")) {
				oChooser.openFilePicker();
			}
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
				stripType: "Success",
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
			var oViewer = this.getView().getModel("psViewer").getData();
			this._download(oViewer.ID, oViewer.admin);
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
		/* Upload and release (payslip admins)                         */
		/* =========================================================== */

		/**
		 * Reads the pay-day banner and the current upload. An upload still being sorted
		 * - this admin's own, after a reload or a timed-out sign-in, or someone else's -
		 * is followed until it is done.
		 */
		_loadUpload: function () {
			var oUp = this.getView().getModel("up");
			PayslipService.adminSummary().then(function (oSummary) {
				oUp.setProperty("/banner", this._bannerText(oSummary));
			}.bind(this)).catch(function (oError) {
				MessageBox.error(this._text("psErrorUpload"), { details: oError.message });
			}.bind(this));
			this._poll();
			this._loadExceptions();
			this._loadHeld();
			this._loadRelease();
		},

		/* ---- What needs a person (exceptions) and who is missing ---- */

		/**
		 * Reads the payslips that need a person, the people they can be sorted to and
		 * who has nothing for this month's pay run. Keeps the one being fixed selected
		 * while it is still in the queue.
		 * @param {string} [sSelect] a payslip to select (from Review on All payslips)
		 * @returns {Promise} settles once loaded
		 */
		_loadExceptions: function (sSelect) {
			var oFix = this.getView().getModel("fix");
			return Promise.all([
				PayslipService.listPayslips({ filter: "(Status eq 'NeedsAttention' or Status eq 'SendAnotherWay')", skip: 0, top: 500 }),
				oFix.getProperty("/people").length ? Promise.resolve(null) : PayslipService.people(),
				PayslipService.missingPeople()
			]).then(function (aResults) {
				this._aExceptions = aResults[0].rows;
				oFix.setProperty("/items", this._aExceptions.map(function (oRow) {
					return {
						ID: oRow.ID,
						title: this._exceptionTitle(oRow),
						issue: oRow.Reason,
						period: periodText(oRow.PayPeriod),
						manual: oRow.Status === "SendAnotherWay"
					};
				}, this));
				if (aResults[1]) {
					oFix.setProperty("/people", aResults[1].map(function (oPerson) {
						return { key: oPerson.EmployeeID, text: oPerson.Name, more: oPerson.Number + " \u00b7 " + oPerson.Office +
							(oPerson.CanSignIn ? "" : " \u00b7 " + this._text("psLeft")) };
					}, this));
				}
				var oMissing = aResults[2];
				oFix.setProperty("/period", oMissing.period);
				oFix.setProperty("/months", this._monthChoices(oMissing.period));
				oFix.setProperty("/missingTitle", this._text("psMissingTitle", [periodText(oMissing.period)]));
				oFix.setProperty("/missing", oMissing.people.map(function (oPerson) {
					return {
						EmployeeID: oPerson.EmployeeID,
						name: oPerson.Name,
						more: oPerson.Number + " \u00b7 " + oPerson.Office,
						notExpected: !!oPerson.NotExpected,
						status: oPerson.NotExpected ? this._text("psNotExpectedAs", [oPerson.NotExpected.Reason]) +
							(oPerson.NotExpected.Note ? " \u2013 " + oPerson.NotExpected.Note : "") : this._text("psNoPayslipYet")
					};
				}, this));

				var sKeep = sSelect || oFix.getProperty("/selectedId");
				var bStillThere = this._aExceptions.some(function (oRow) {
					return oRow.ID === sKeep;
				});
				this._showException(bStillThere ? sKeep : (this._aExceptions[0] && this._aExceptions[0].ID) || "");
			}.bind(this)).catch(function (oError) {
				MessageBox.error(this._text("psErrorExceptions"), { details: oError.message });
			}.bind(this));
		},

		/**
		 * What a payslip in the queue is called: the person when HRX is sure who it is,
		 * otherwise the name as read (in quotes), otherwise its file name.
		 * @param {object} oRow a payslip that needs a person
		 * @returns {string} its title
		 */
		_exceptionTitle: function (oRow) {
			var bSure = oRow.EmployeeName && oRow.Kind !== "LowConfidence";
			if (bSure) {
				return oRow.EmployeeName;
			}
			if (oRow.NameRead) {
				return "\u201c" + oRow.NameRead + "\u201d";
			}
			return oRow.FileName || this._text("psNoNameRead");
		},

		/**
		 * @param {string} sRun this month's pay run, "yyyy-MM"
		 * @returns {Array<object>} it and the 23 months before it - never a future month
		 */
		_monthChoices: function (sRun) {
			var aParts = sRun.split("-").map(Number);
			var aMonths = [];
			for (var i = 0; i < 24; i++) {
				var oMonth = new Date(aParts[0], aParts[1] - 1 - i, 1);
				var sKey = oMonth.getFullYear() + "-" + String(oMonth.getMonth() + 1).padStart(2, "0");
				aMonths.push({ key: sKey, text: periodText(sKey) });
			}
			return aMonths;
		},

		/**
		 * Opens one payslip in the fix panel: what was read, what is wrong, what to do,
		 * and the choices filled in with what HRX could work out.
		 * @param {string} sId the payslip
		 */
		_showException: function (sId) {
			var oFix = this.getView().getModel("fix");
			var oRow = (this._aExceptions || []).filter(function (o) {
				return o.ID === sId;
			})[0];
			oFix.setProperty("/selectedId", oRow ? sId : "");
			if (!oRow) {
				oFix.setProperty("/sel", null);
				return;
			}
			var sKind = oRow.Kind || (oRow.Status === "SendAnotherWay" ? "CannotSignIn" : "NoMatch");
			var aCandidates = oRow.Candidates || [];
			oFix.setProperty("/sel", {
				ID: oRow.ID,
				kind: sKind,
				title: this._exceptionTitle(oRow),
				reason: oRow.Reason,
				read: this._text("psReadAs", [oRow.NameRead || "\u2014", oRow.NumberRead || "\u2014", oRow.PayDate ? formatter.date(oRow.PayDate) : "\u2014"]) +
					(aCandidates.length ? " \u00b7 " + this._text("psSuggested", [aCandidates.map(function (c) {
						return c.Name;
					}).join(" or ")]) : ""),
				fileName: oRow.FileName || "",
				help: this._text("psHelp" + sKind),
				url: PayslipService.adminPayslipUrl(oRow.ID),
				canChoose: sKind !== "CannotSignIn",
				showMode: sKind === "Duplicate",
				canSend: sKind === "CannotSignIn",
				canRetry: sKind === "Unreadable" || sKind === "NoName"
			});
			oFix.setProperty("/form", {
				// What HRX could work out: the matched person (or the only suggestion) and the month
				employee: oRow.EmployeeID || (aCandidates.length === 1 ? aCandidates[0].EmployeeID : ""),
				period: sKind === "NoDate" || sKind === "FutureDate" ? "" : oRow.PayPeriod,
				mode: "",
				extraLabel: "Bonus"
			});
		},

		onSelectException: function (oEvent) {
			var oItem = oEvent.getParameter("listItem") || oEvent.getSource();
			this._showException(oItem.getBindingContext("fix").getProperty("ID"));
		},

		/**
		 * Confirm: sorts the payslip to the person and month chosen. If they already have
		 * a payslip for that month, the service says so and the panel asks whether this
		 * one is an extra payslip or replaces it.
		 */
		onFixConfirm: function () {
			var oFix = this.getView().getModel("fix");
			var oSel = oFix.getProperty("/sel");
			var oForm = oFix.getProperty("/form");
			if (!oForm.employee || !oForm.period) {
				MessageBox.warning(this._text("psChoosePersonMonth"));
				return;
			}
			if (oSel.showMode && !oForm.mode) {
				MessageBox.warning(this._text("psChooseMode"));
				return;
			}
			this._fixAction(PayslipService.resolve({
				payslip: oSel.ID,
				employee: oForm.employee,
				period: oForm.period,
				mode: oForm.mode || undefined,
				extraLabel: oForm.mode === "extra" ? oForm.extraLabel : undefined
			}), "psFixed").catch(function (oError) {
				// A second payslip for that month: ask whether it is extra or a replacement
				if (oError.status === 409) {
					oFix.setProperty("/sel/showMode", true);
					oFix.setProperty("/sel/help", this._text("psHelpDuplicate"));
				}
			}.bind(this));
		},

		onFixModeSelect: function (oEvent) {
			this.getView().getModel("fix").setProperty("/form/mode", oEvent.getParameter("selectedIndex") === 0 ? "extra" : "replace");
		},

		onFixMarkSent: function () {
			this._fixAction(PayslipService.markSent(this.getView().getModel("fix").getProperty("/sel/ID")), "psMarkedSent").catch(function () { /* shown by _fixAction */ });
		},

		onFixRetry: function () {
			var sId = this.getView().getModel("fix").getProperty("/sel/ID");
			this._fixAction(PayslipService.retry(sId).then(function (oResult) {
				if (oResult.status === "NeedsAttention" || oResult.status === "SendAnotherWay") {
					MessageBox.information(this._text("psRetryStill", [oResult.reason]));
				}
				return oResult;
			}.bind(this)), "psRetried").catch(function () { /* shown by _fixAction */ });
		},

		onFixReject: function () {
			this.getView().getModel("fix").setProperty("/rejectReason", "");
			this._dialog("_pRejectDialog", "bsx.hrx.hrx2026.fragment.PayslipRejectDialog").then(function (oDialog) {
				oDialog.open();
			});
		},

		onConfirmReject: function () {
			var oFix = this.getView().getModel("fix");
			var sReason = oFix.getProperty("/rejectReason").trim();
			if (!sReason) {
				return;
			}
			this._closeDialog("_pRejectDialog");
			this._fixAction(PayslipService.reject(oFix.getProperty("/sel/ID"), sReason), "psRejected").catch(function () { /* shown by _fixAction */ });
		},

		onCancelReject: function () {
			this._closeDialog("_pRejectDialog");
		},

		/**
		 * Runs one fix, then reads the queue, the missing list and the banner again.
		 * @param {Promise} pAction the service call
		 * @param {string} sDoneKey the text to show when it worked
		 * @returns {Promise} rejects (after showing the service's message) when it failed
		 */
		_fixAction: function (pAction, sDoneKey) {
			var oViewModel = this.getView().getModel("psView");
			oViewModel.setProperty("/busy", true);
			return pAction.then(function (oResult) {
				MessageToast.show(this._text(sDoneKey));
				this._loadUpload();
				return oResult;
			}.bind(this)).catch(function (oError) {
				// A second payslip for the month is a question (extra or replace?), not a failure
				if (oError.status === 409) {
					MessageBox.information(oError.message);
				} else {
					MessageBox.error(oError.message);
				}
				throw oError;
			}).finally(function () {
				oViewModel.setProperty("/busy", false);
			});
		},

		/**
		 * "Not expected": records that someone needs no payslip for this pay run, with
		 * a reason, so they stop counting as missing.
		 * @param {sap.ui.base.Event} oEvent the button press on their row
		 */
		onNotExpected: function (oEvent) {
			var oPerson = oEvent.getSource().getBindingContext("fix").getObject();
			var oFix = this.getView().getModel("fix");
			oFix.setProperty("/neReasons", NOT_EXPECTED_REASONS.map(function (sKey) {
				return { key: this._text(sKey), text: this._text(sKey) };
			}, this));
			oFix.setProperty("/ne", { employee: oPerson.EmployeeID, name: oPerson.name, reason: this._text(NOT_EXPECTED_REASONS[0]), note: "" });
			this._dialog("_pNotExpectedDialog", "bsx.hrx.hrx2026.fragment.PayslipNotExpectedDialog").then(function (oDialog) {
				oDialog.open();
			});
		},

		onConfirmNotExpected: function () {
			var oFix = this.getView().getModel("fix");
			var oNe = oFix.getProperty("/ne");
			this._closeDialog("_pNotExpectedDialog");
			this._fixAction(PayslipService.markNotExpected({
				employee: oNe.employee,
				period: oFix.getProperty("/period"),
				reason: oNe.reason,
				note: oNe.note.trim()
			}), "psMarkedNotExpected").catch(function () { /* shown by _fixAction */ });
		},

		onCancelNotExpected: function () {
			this._closeDialog("_pNotExpectedDialog");
		},

		onExpectedAgain: function (oEvent) {
			var oPerson = oEvent.getSource().getBindingContext("fix").getObject();
			this._fixAction(PayslipService.undoNotExpected(oPerson.EmployeeID, this.getView().getModel("fix").getProperty("/period")),
				"psExpectedAgain").catch(function () { /* shown by _fixAction */ });
		},

		/* ---- Payslips for months already released ---- */

		/**
		 * Reads the payslips held because their month has already been released, and
		 * groups them by month: each month is added or rejected as a whole.
		 */
		_loadHeld: function () {
			var oFix = this.getView().getModel("fix");
			PayslipService.listPayslips({ filter: "Status eq 'Held'", skip: 0, top: 500 }).then(function (oList) {
				var mMonths = {};
				oList.rows.forEach(function (oRow) {
					mMonths[oRow.PayPeriod] = (mMonths[oRow.PayPeriod] || []).concat(oRow.EmployeeName || oRow.NameRead || oRow.FileName);
				});
				oFix.setProperty("/held", Object.keys(mMonths).sort().map(function (sPeriod) {
					var aNames = mMonths[sPeriod];
					return {
						period: sPeriod,
						title: this._text(aNames.length === 1 ? "psHeldOne" : "psHeldCount", [aNames.length, periodText(sPeriod)]),
						names: aNames.join(", ")
					};
				}, this));
			}.bind(this)).catch(function (oError) {
				MessageBox.error(this._text("psErrorExceptions"), { details: oError.message });
			}.bind(this));
		},

		/**
		 * Add them: the held payslips for that month become ready, and go out with the
		 * next release (an older month brings no notification).
		 */
		onAddHeld: function (oEvent) {
			var sPeriod = oEvent.getSource().getBindingContext("fix").getProperty("period");
			this._fixAction(PayslipService.confirmReleasedMonth(sPeriod, true), "psHeldAdded")
				.catch(function () { /* shown by _fixAction */ });
		},

		/**
		 * Don't add: the held payslips for that month are rejected. Asked first, as it
		 * cannot be undone (they would need uploading again).
		 */
		onRejectHeld: function (oEvent) {
			var oMonth = oEvent.getSource().getBindingContext("fix").getObject();
			MessageBox.confirm(this._text("psHeldRejectConfirm", [periodText(oMonth.period)]), {
				actions: [this._text("psHeldReject"), MessageBox.Action.CANCEL],
				emphasizedAction: this._text("psHeldReject"),
				onClose: function (sAction) {
					if (sAction === this._text("psHeldReject")) {
						this._fixAction(PayslipService.confirmReleasedMonth(oMonth.period, false), "psHeldRejected")
							.catch(function () { /* shown by _fixAction */ });
					}
				}.bind(this)
			});
		},

		_dialog: function (sKey, sName) {
			if (!this[sKey]) {
				this[sKey] = Fragment.load({ id: this.getView().getId(), name: sName, controller: this }).then(function (oDialog) {
					this.getView().addDependent(oDialog);
					return oDialog;
				}.bind(this));
			}
			return this[sKey];
		},

		_closeDialog: function (sKey) {
			if (this[sKey]) {
				this[sKey].then(function (oDialog) {
					oDialog.close();
				});
			}
		},

		/**
		 * @param {object} oSummary from adminSummary
		 * @returns {string} "Pay day for December 2026 is Thu 24 Dec 2026, in 16 days. ..."
		 */
		_bannerText: function (oSummary) {
			var oPayDay = new Date(oSummary.payDay + "T00:00:00");
			var oToday = new Date();
			oToday.setHours(0, 0, 0, 0);
			var iDays = Math.round((oPayDay - oToday) / 864e5);
			var sWhen = iDays > 1 ? this._text("psInDays", [iDays]) : iDays === 1 ? this._text("psTomorrow") :
				iDays === 0 ? this._text("psToday") : this._text("psDaysAgo", [-iDays]);
			return this._text("psPayDayBanner", [periodText(oSummary.runPeriod),
				oPayDay.toLocaleDateString("en-GB", { weekday: "short" }) + " " + formatter.date(oPayDay), sWhen,
				oSummary.releasedForRun, oSummary.activePeople]);
		},

		onWrongFileType: function (oEvent) {
			MessageBox.warning(this._text("psWrongType", [oEvent.getParameter("fileName")]));
		},

		onFilesChosen: function (oEvent) {
			var aFiles = Array.prototype.slice.call(oEvent.getParameter("files") || []);
			oEvent.getSource().clear();
			this._startUpload(aFiles);
		},

		/**
		 * Sends the files to be sorted. Files over the size limits are refused here,
		 * before anything is sent; everything else (wrong types, hidden files, ones
		 * already uploaded) the service sorts out and lists in the summary.
		 * @param {Array<File>} aFiles the files chosen or dropped
		 */
		_startUpload: function (aFiles) {
			var oUp = this.getView().getModel("up");
			if (!aFiles.length || oUp.getProperty("/locked") || oUp.getProperty("/sorting")) {
				return;
			}
			var aTooBig = aFiles.filter(function (oFile) {
				return /\.zip$/i.test(oFile.name) ? oFile.size > MAX_ZIP_BYTES : /\.pdf$/i.test(oFile.name) && oFile.size > MAX_PDF_BYTES;
			});
			if (aTooBig.length) {
				MessageBox.error(this._text("psTooBig", [aTooBig.map(function (oFile) {
					return oFile.name;
				}).join(", ")]));
				return;
			}

			oUp.setProperty("/sorting", true);
			oUp.setProperty("/summary", null);
			oUp.setProperty("/progress", 0);
			oUp.setProperty("/progressText", this._text("psSending"));
			PayslipService.upload(aFiles).then(function () {
				this._poll();
			}.bind(this)).catch(function (oError) {
				oUp.setProperty("/sorting", false);
				MessageBox.error(oError.message);
				this._poll();
			}.bind(this));
		},

		/**
		 * Reads the current upload and shows it: its progress while it is being sorted
		 * (and reads it again in a second), its summary once it is done. Someone else's
		 * upload being sorted locks the box, saying whose.
		 */
		_poll: function () {
			var oUp = this.getView().getModel("up");
			clearTimeout(this._iPoll);
			PayslipService.currentUpload().then(function (oUpload) {
				var bSorting = !!oUpload && oUpload.State === "Sorting";
				oUp.setProperty("/sorting", bSorting);
				oUp.setProperty("/locked", bSorting && !oUpload.IsMine);
				oUp.setProperty("/lockText", bSorting && !oUpload.IsMine ? this._text("psSomeoneUploading", [oUpload.ByName]) : "");
				if (bSorting) {
					oUp.setProperty("/progress", oUpload.Total ? Math.round(oUpload.Sorted / oUpload.Total * 100) : 0);
					oUp.setProperty("/progressText", this._text("psSortedOf", [oUpload.Sorted, oUpload.Total]));
					this._iPoll = setTimeout(this._poll.bind(this), POLL_MS);
					return;
				}
				var bJustFinished = !!this._bWasSorting && !!oUpload;
				this._bWasSorting = false;
				oUp.setProperty("/summary", oUpload && oUpload.Summary ? this._summaryLines(oUpload.Summary) : null);
				if (bJustFinished) {
					MessageToast.show(this._text("psSortedToast", [oUpload.Summary.sorted, oUpload.Summary.matched, oUpload.Summary.attention]));
					this._loadUpload();
				}
			}.bind(this)).catch(function (oError) {
				MessageBox.error(this._text("psErrorUpload"), { details: oError.message });
			}.bind(this));
			this._bWasSorting = this._bWasSorting || oUp.getProperty("/sorting");
		},

		_stopPolling: function () {
			clearTimeout(this._iPoll);
			this._iPoll = null;
			clearTimeout(this._iReleaseTimer);
		},

		/**
		 * @param {object} oSummary an upload's summary from the service
		 * @returns {object} what the summary shows: the main line (and whether anything
		 * needed attention) and what was ignored
		 */
		_summaryLines: function (oSummary) {
			var aPeriods = oSummary.periods || [];
			var sPeriods = aPeriods.length === 1 ? periodText(aPeriods[0]) :
				this._text("psSeveralPeriods", [periodText(aPeriods[0]), periodText(aPeriods[aPeriods.length - 1])]);
			var aIgnored = oSummary.ignored || [];
			// Payslips for months already released, waiting to be added (Months already released)
			var iHeld = (oSummary.held || []).reduce(function (iSum, oMonth) {
				return iSum + oMonth.count;
			}, 0);
			return {
				main: this._text("psSummaryMain", [oSummary.sorted, sPeriods, oSummary.matched, oSummary.attention]) +
					(iHeld ? " " + this._text(iHeld === 1 ? "psSummaryHeldOne" : "psSummaryHeldCount", [iHeld]) : "") +
					(aIgnored.length ? " " + this._text(aIgnored.length === 1 ? "psIgnoredOne" : "psIgnoredCount", [aIgnored.length]) : ""),
				mainType: oSummary.attention || iHeld ? "Warning" : "Success",
				ignored: aIgnored.length ? this._text("psIgnoredList", [aIgnored.map(function (o) {
					return o.name + " (" + o.reason + ")";
				}).join(", ")]) : ""
			};
		},

		/* ---- Spot check and release ---- */

		/**
		 * Reads what stands between the matched payslips and release (the spot check,
		 * what still needs fixing, who has nothing), any release waiting to go, and the
		 * recent releases. A release waiting to go is read again once it is due.
		 * @returns {Promise} settles once loaded
		 */
		_loadRelease: function () {
			var oRel = this.getView().getModel("rel");
			clearTimeout(this._iReleaseTimer);

			PayslipService.recentReleases().then(function (aReleases) {
				oRel.setProperty("/recent", aReleases.map(function (oRelease) {
					return {
						ID: oRelease.ID,
						title: this._text(oRelease.Count === 1 ? "psRecentOne" : "psRecentCount", [oRelease.Count,
							oRelease.Periods.map(periodText).join(", ")]),
						sub: formatter.dateTime(oRelease.At) + " · " + oRelease.ByName + " · " + this._text("psMode_" + oRelease.Mode),
						stateText: this._text(oRelease.Emergency ? "psRelEmergency" : "psRel" + oRelease.State),
						state: oRelease.State === "Released" ? (oRelease.Emergency ? "Warning" : "Success") : oRelease.State === "Cancelled" ? "None" : "Information",
						reason: oRelease.Reason || "",
						canSelect: oRelease.State === "Released"
					};
				}, this));
			}.bind(this)).catch(function (oError) {
				MessageBox.error(this._text("psErrorRelease"), { details: oError.message });
			}.bind(this));

			return PayslipService.releaseCheck().then(this._showRelease.bind(this)).catch(function (oError) {
				MessageBox.error(this._text("psErrorRelease"), { details: oError.message });
			}.bind(this));
		},

		/**
		 * Shows the release check: the payslips picked for the spot check (and how each
		 * went), the reasons release is blocked, the release choices and any release
		 * waiting to go.
		 * @param {object} oCheck from releaseCheck
		 */
		_showRelease: function (oCheck) {
			var oRel = this.getView().getModel("rel");
			var oPeople = {};

			oRel.setProperty("/check", oCheck);
			oRel.setProperty("/ready", oCheck.ready);
			oRel.setProperty("/readyText", oCheck.ready ? this._text(oCheck.ready === 1 ? "psReadyOne" : "psReadyCount",
				[oCheck.ready, oCheck.readyPeriods.map(periodText).join(", ")]) : "");
			oRel.setProperty("/spotText", oCheck.spot.failed ? this._text("psSpotAll", [oCheck.spot.done, oCheck.spot.required]) :
				this._text("psSpotSome", [oCheck.spot.done, oCheck.spot.required]));
			oRel.setProperty("/history", oCheck.history && oCheck.history.length ?
				this._text("psHistoryNote", [oCheck.history.map(periodText).join(", ")]) : "");
			oRel.setProperty("/blockers", oCheck.blockers);
			oRel.setProperty("/modes", ["in15", "now", "payday", "pilot"].map(function (sMode) {
				return { key: sMode, text: this._text("psModeChoice_" + sMode, [formatter.date(oCheck.payDay)]) };
			}, this));
			if (!oCheck.canRelease) {
				oRel.setProperty("/checked", false);
			}

			// The picked payslips, with who HRX matched each to
			PayslipService.listPayslips({ filter: "(Status eq 'Ready' or Status eq 'NeedsAttention')", skip: 0, top: 500 }).then(function (oList) {
				oList.rows.forEach(function (oRow) {
					oPeople[oRow.ID] = oRow;
				});
				oRel.setProperty("/picks", oCheck.spot.picks.map(function (sId) {
					var oRow = oPeople[sId] || {};
					var sResult = oCheck.spot.checked[sId] || "";
					return {
						ID: sId,
						name: oRow.EmployeeName || oRow.NameRead || oRow.FileName || "",
						more: [oRow.EmployeeNumber, oRow.Office, oRow.PayPeriod && periodText(oRow.PayPeriod)].filter(Boolean).join(" · "),
						result: sResult,
						resultText: sResult ? this._text(sResult === "pass" ? "psSpotPassed" : "psSpotFailed") : this._text("psSpotToDo"),
						resultState: sResult === "pass" ? "Success" : sResult === "fail" ? "Error" : "None"
					};
				}, this));
			}.bind(this)).catch(function (oError) {
				MessageBox.error(this._text("psErrorRelease"), { details: oError.message });
			}.bind(this));

			oRel.setProperty("/scheduled", oCheck.scheduled);
			oRel.setProperty("/scheduledText", oCheck.scheduled ? this._text("psScheduledText", [oCheck.scheduled.Count,
				formatter.dateTime(oCheck.scheduled.At), oCheck.scheduled.ByName]) : "");
			// Read again once the release waiting to go is due (the service releases it)
			if (oCheck.scheduled) {
				var iWait = new Date(oCheck.scheduled.At).getTime() - Date.now() + 1500;
				this._iReleaseTimer = setTimeout(this._loadUpload.bind(this), Math.max(iWait, 1500));
			}
		},

		/**
		 * Check, on a payslip picked for the spot check: opens it, asking whether it is
		 * the person HRX matched it to.
		 */
		onSpotCheck: function (oEvent) {
			var oPick = oEvent.getSource().getBindingContext("rel").getObject();
			this.getView().setModel(new JSONModel({
				ID: oPick.ID,
				admin: true,
				spot: true,
				title: this._text("psSpotTitle", [oPick.name]),
				checked: this._text("psSpotQuestion", [oPick.name, oPick.more]),
				stripType: "Information",
				url: PayslipService.adminPayslipUrl(oPick.ID)
			}), "psViewer");
			this._viewer().then(function (oDialog) {
				oDialog.open();
			});
		},

		onSpotPass: function () {
			this._recordSpotCheck("pass");
		},

		/**
		 * Wrong person: the payslip goes back to Needs attention, and every matched
		 * payslip must now be checked before release (emergency release is blocked).
		 */
		onSpotFail: function () {
			MessageBox.confirm(this._text("psSpotFailConfirm"), {
				actions: [this._text("psSpotFailYes"), MessageBox.Action.CANCEL],
				emphasizedAction: this._text("psSpotFailYes"),
				onClose: function (sAction) {
					if (sAction === this._text("psSpotFailYes")) {
						this._recordSpotCheck("fail");
					}
				}.bind(this)
			});
		},

		_recordSpotCheck: function (sResult) {
			var sId = this.getView().getModel("psViewer").getProperty("/ID");
			this.onCloseViewer();
			this._fixAction(PayslipService.recordSpotCheck(sId, sResult), sResult === "pass" ? "psSpotPassDone" : "psSpotFailDone")
				.catch(function () { /* shown by _fixAction */ });
		},

		/**
		 * Fix now, on a reason release is blocked: goes to the payslip in Needs attention,
		 * the missing list, or the spot check.
		 */
		onFixBlocker: function (oEvent) {
			var oBlocker = oEvent.getSource().getBindingContext("rel").getObject();
			this._closeDialog("_pEmergencyDialog");
			if (oBlocker.payslip) {
				this._showException(oBlocker.payslip);
			}
			var oTarget = this.byId({ exception: "exceptionList", missing: "missingTable", spot: "spotTable", held: "heldTable" }[oBlocker.kind]);
			if (oTarget && oTarget.getDomRef()) {
				oTarget.getDomRef().scrollIntoView({ behavior: "smooth", block: "center" });
			}
		},

		/**
		 * Opens All payslips on just the matched payslips, to check the list before
		 * ticking "I have checked the matched list".
		 */
		onViewMatchedList: function () {
			var oAdm = this.getView().getModel("adm");
			var oViewModel = this.getView().getModel("psView");
			oAdm.setProperty("/release", "");
			oAdm.setProperty("/status", "ready");
			oAdm.setProperty("/period", "");
			oAdm.setProperty("/office", "");
			oAdm.setProperty("/search", "");
			oViewModel.setProperty("/tab", "all");
			oViewModel.setProperty("/tabTitle", this._text("psTabAll"));
			this._stopPolling();
			this._loadAll();
		},

		/**
		 * Release, in the way chosen: in 15 minutes (can be cancelled until then), now,
		 * on pay day at 09:00, or a pilot to the payslip admins only. Releasing now is
		 * asked first, as people are told at once.
		 */
		onRelease: function () {
			var oRel = this.getView().getModel("rel");
			var sMode = oRel.getProperty("/mode");
			var fnGo = function () {
				this._fixAction(PayslipService.release(sMode), "psReleased_" + sMode).catch(function () { /* shown by _fixAction */ });
			}.bind(this);
			if (sMode !== "now") {
				fnGo();
				return;
			}
			MessageBox.confirm(this._text("psReleaseNowConfirm", [oRel.getProperty("/ready")]), {
				actions: [this._text("psReleaseNowYes"), MessageBox.Action.CANCEL],
				emphasizedAction: this._text("psReleaseNowYes"),
				onClose: function (sAction) {
					if (sAction === this._text("psReleaseNowYes")) {
						fnGo();
					}
				}.bind(this)
			});
		},

		onCancelRelease: function () {
			this._fixAction(PayslipService.cancelRelease(this.getView().getModel("rel").getProperty("/scheduled/ID")), "psReleaseCancelled")
				.catch(function () { /* shown by _fixAction */ });
		},

		/**
		 * Emergency release: releases only what is in order. The dialog lists each
		 * problem (with Fix now) and who will not get a payslip, and asks for a reason.
		 */
		onEmergencyRelease: function () {
			var oRel = this.getView().getModel("rel");
			var aNotCovered = oRel.getProperty("/check/notCovered") || [];
			oRel.setProperty("/emergency", {
				reason: "",
				understood: false,
				notCovered: aNotCovered.length ? this._text("psEmergencyNotCovered", [aNotCovered.join(", ")]) : ""
			});
			this._dialog("_pEmergencyDialog", "bsx.hrx.hrx2026.fragment.PayslipEmergencyDialog").then(function (oDialog) {
				oDialog.open();
			});
		},

		onConfirmEmergency: function () {
			var oEmergency = this.getView().getModel("rel").getProperty("/emergency");
			this._fixAction(PayslipService.emergencyRelease(oEmergency.reason.trim()), "psEmergencyDone").then(function () {
				this._closeDialog("_pEmergencyDialog");
			}.bind(this)).catch(function () { /* shown by _fixAction; the dialog stays open */ });
		},

		onCancelEmergency: function () {
			this._closeDialog("_pEmergencyDialog");
		},

		/**
		 * Select payslips, on a recent release: All payslips showing only that release's
		 * payslips, ready to tick and recall.
		 */
		onSelectRelease: function (oEvent) {
			var oRelease = oEvent.getSource().getBindingContext("rel").getObject();
			var oAdm = this.getView().getModel("adm");
			var oViewModel = this.getView().getModel("psView");
			oAdm.setProperty("/release", oRelease.ID);
			oAdm.setProperty("/releaseText", this._text("psShowingRelease", [oRelease.title, oRelease.sub]));
			oAdm.setProperty("/status", "");
			oAdm.setProperty("/period", "");
			oAdm.setProperty("/office", "");
			oAdm.setProperty("/search", "");
			oViewModel.setProperty("/tab", "all");
			oViewModel.setProperty("/tabTitle", this._text("psTabAll"));
			this._stopPolling();
			this._loadAll();
		},

		onClearReleaseFilter: function () {
			this.getView().getModel("adm").setProperty("/release", "");
			this._reloadList();
		},

		/* =========================================================== */
		/* All payslips (payslip admins)                               */
		/* =========================================================== */

		/**
		 * Reads the pay run's summary (the tiles and the choices for the filters), then
		 * the first page of the list. Every call is refused by the service for anyone
		 * without the Payslip admin role.
		 */
		_loadAll: function () {
			var oAdm = this.getView().getModel("adm");
			var oViewModel = this.getView().getModel("psView");

			oViewModel.setProperty("/busy", true);
			PayslipService.adminSummary().then(function (oSummary) {
				oAdm.setProperty("/summary", oSummary);
				oAdm.setProperty("/tiles", this._summaryTiles(oSummary));
				oAdm.setProperty("/offices", [{ key: "", text: this._text("psAllOffices") }].concat(oSummary.offices.map(function (sOffice) {
					return { key: sOffice, text: sOffice };
				})));
				oAdm.setProperty("/periods", this._periodChoices(oSummary));
				return this._reloadList();
			}.bind(this)).catch(function (oError) {
				MessageBox.error(this._text("psErrorAll"), { details: oError.message });
			}.bind(this)).finally(function () {
				oViewModel.setProperty("/busy", false);
			});
		},

		/**
		 * @param {object} oSummary from adminSummary
		 * @returns {Array<object>} the four tiles: label, value, sub-line and colour
		 */
		_summaryTiles: function (oSummary) {
			var sRun = periodText(oSummary.runPeriod);
			return [{
				icon: "sap-icon://tabler/alert-triangle",
				label: this._text("psTileAttention"),
				value: String(oSummary.needsAttention),
				sub: this._text(oSummary.needsAttention ? "psTileAttentionSub" : "psTileAttentionNone"),
				tone: oSummary.needsAttention ? "warn" : "ok"
			}, {
				icon: "sap-icon://tabler/clock-hour-4",
				label: this._text("psTileReady"),
				value: String(oSummary.ready),
				sub: this._text("psTileReadySub"),
				tone: "neu"
			}, {
				icon: "sap-icon://tabler/circle-check",
				label: this._text("psTileReleased", [sRun]),
				value: this._text("psTileReleasedValue", [oSummary.releasedForRun, oSummary.activePeople]),
				sub: this._text("psTileReleasedSub"),
				tone: "ok"
			}, {
				icon: "sap-icon://employee-rejections",
				label: this._text("psTileMissing", [sRun]),
				value: String(oSummary.missingForRun),
				sub: this._text(oSummary.missingForRun ? "psTileMissingSub" : "psTileMissingNone"),
				tone: oSummary.missingForRun ? "crit" : "ok"
			}];
		},

		/**
		 * The period picker: all months, then each financial year with payslips (the
		 * whole year, then its months, newest first, up to this month's pay run).
		 * @param {object} oSummary from adminSummary
		 * @returns {Array<object>} the choices: key and text
		 */
		_periodChoices: function (oSummary) {
			var aChoices = [{ key: "", text: this._text("psAllMonths") }];
			oSummary.years.forEach(function (iStart) {
				aChoices.push({ key: "fy:" + iStart, text: this._text("psYearOption", [iStart, iStart + 1]) });
				for (var i = 11; i >= 0; i--) {
					var oMonth = new Date(iStart, 3 + i, 1);
					var sKey = oMonth.getFullYear() + "-" + String(oMonth.getMonth() + 1).padStart(2, "0");
					if (sKey <= oSummary.runPeriod) {
						aChoices.push({ key: sKey, text: "\u2003" + periodText(sKey) });
					}
				}
			}, this);
			return aChoices;
		},

		/**
		 * @param {boolean} [bWithoutStatus] leave the status filter out (for the counts on the filters)
		 * @returns {string} the OData $filter for what the admin has chosen
		 */
		_listFilter: function (bWithoutStatus) {
			var oAdm = this.getView().getModel("adm").getData();
			// A payslip replaced by a corrected one is history, not a row in the list
			var aParts = ["Status ne 'Replaced'"];
			if (oAdm.period.indexOf("fy:") === 0) {
				var iYear = Number(oAdm.period.slice(3));
				aParts.push("PayPeriod ge '" + iYear + "-04'", "PayPeriod le '" + (iYear + 1) + "-03'");
			} else if (oAdm.period) {
				aParts.push("PayPeriod eq '" + oAdm.period + "'");
			}
			if (oAdm.office) {
				aParts.push("Office eq '" + oAdm.office.replace(/'/g, "''") + "'");
			}
			if (oAdm.release) {
				aParts.push("ReleaseID eq '" + oAdm.release.replace(/'/g, "''") + "'");
			}
			var oStatus = STATUS_FILTERS.filter(function (o) {
				return o.key === oAdm.status;
			})[0];
			if (!bWithoutStatus && oStatus && oStatus.filter) {
				aParts.push(oStatus.filter);
			}
			return aParts.join(" and ");
		},

		/**
		 * Starts the list again from its first page, with fresh counts on the status
		 * filters, and clears the ticks (they belonged to the old list).
		 * @returns {Promise} settles once loaded
		 */
		_reloadList: function () {
			var oAdm = this.getView().getModel("adm");
			var sSearch = oAdm.getProperty("/search").trim();
			var sBase = this._listFilter(true);

			oAdm.setProperty("/picked", {});
			oAdm.setProperty("/pickedCount", 0);
			oAdm.setProperty("/allPicked", false);

			return Promise.all([
				PayslipService.listPayslips({ filter: this._listFilter(), search: sSearch, skip: 0, top: PAGE_SIZE }),
				Promise.all(STATUS_FILTERS.map(function (oStatus) {
					return PayslipService.countPayslips(oStatus.filter ? sBase + " and " + oStatus.filter : sBase, sSearch);
				})),
				PayslipService.countPayslips(this._releasedFilter(), sSearch)
			]).then(function (aResults) {
				oAdm.setProperty("/rows", aResults[0].rows.map(this._toAdminRow, this));
				oAdm.setProperty("/total", aResults[0].count);
				oAdm.setProperty("/filters", STATUS_FILTERS.map(function (oStatus, iIndex) {
					return {
						key: oStatus.key,
						label: this._text(oStatus.textKey) + " (" + aResults[1][iIndex] + ")"
					};
				}, this));
				oAdm.setProperty("/releasedTotal", aResults[2]);
				oAdm.setProperty("/releasedText", this._text("psReleasedCount", [aResults[2]]));
				this._recallTexts();
			}.bind(this)).catch(function (oError) {
				MessageBox.error(this._text("psErrorAll"), { details: oError.message });
			}.bind(this));
		},

		/**
		 * @returns {string} the $filter for the released payslips in the list as filtered
		 * - what "Select all" ticks
		 */
		_releasedFilter: function () {
			return this._listFilter(true) + " and (Status eq 'Released')" + (function (sStatus) {
				var oStatus = STATUS_FILTERS.filter(function (o) {
					return o.key === sStatus;
				})[0];
				return oStatus && oStatus.filter ? " and " + oStatus.filter : "";
			})(this.getView().getModel("adm").getProperty("/status"));
		},

		/**
		 * @param {object} oPayslip a row from the service
		 * @returns {object} it as the list shows it
		 */
		_toAdminRow: function (oPayslip) {
			var oLook = STATUS_LOOK[oPayslip.Status] || { textKey: "", state: "None" };
			var sName = oPayslip.EmployeeName || (oPayslip.NameRead ? "\u201c" + oPayslip.NameRead + "\u201d" : this._text("psNoNameRead"));
			var bPicked = !!this.getView().getModel("adm").getProperty("/picked")[oPayslip.ID];
			return {
				ID: oPayslip.ID,
				name: sName,
				initials: (oPayslip.EmployeeName || "?").split(" ").map(function (s) {
					return s.charAt(0);
				}).join("").slice(0, 2).toUpperCase(),
				number: (oPayslip.EmployeeNumber || "") + (oPayslip.CanSignIn === false ? " \u00b7 " + this._text("psLeft") : ""),
				office: oPayslip.Office || "\u2014",
				period: periodText(oPayslip.PayPeriod),
				extra: oPayslip.ExtraLabel || "",
				statusText: oLook.textKey ? this._text(oLook.textKey) : oPayslip.Status,
				statusState: oLook.state,
				reason: oPayslip.Status === "Recalled" || oPayslip.Status === "Rejected" || oPayslip.Status === "NeedsAttention" ||
					oPayslip.Status === "SendAnotherWay" ? oPayslip.Reason : "",
				released: oPayslip.ReleasedAt ? formatter.dateTime(oPayslip.ReleasedAt) : "\u2014",
				releasedBy: oPayslip.ReleasedBy ? this._text("psReleasedBy", [oPayslip.ReleasedBy]) : "",
				canPick: oPayslip.Status === "Released",
				picked: bPicked,
				canView: ["Released", "Ready", "Scheduled", "Sent", "Recalled", "Held"].indexOf(oPayslip.Status) !== -1,
				needsReview: ["NeedsAttention", "SendAnotherWay", "Held"].indexOf(oPayslip.Status) !== -1,
				periodKey: oPayslip.PayPeriod,
				employeeName: oPayslip.EmployeeName
			};
		},

		onAllSearch: function () {
			this._reloadList();
		},

		onAllFilterChange: function () {
			this._reloadList();
		},

		onShowMore: function () {
			var oAdm = this.getView().getModel("adm");
			var aRows = oAdm.getProperty("/rows");
			var oViewModel = this.getView().getModel("psView");

			oViewModel.setProperty("/busy", true);
			PayslipService.listPayslips({
				filter: this._listFilter(),
				search: oAdm.getProperty("/search").trim(),
				skip: aRows.length,
				top: PAGE_SIZE
			}).then(function (oPage) {
				oAdm.setProperty("/rows", aRows.concat(oPage.rows.map(this._toAdminRow, this)));
				oAdm.setProperty("/total", oPage.count);
				this._recallTexts();
			}.bind(this)).catch(function (oError) {
				MessageBox.error(this._text("psErrorAll"), { details: oError.message });
			}.bind(this)).finally(function () {
				oViewModel.setProperty("/busy", false);
			});
		},

		/**
		 * A tick on one released payslip.
		 * @param {sap.ui.base.Event} oEvent the CheckBox select event
		 */
		onPickPayslip: function (oEvent) {
			var oAdm = this.getView().getModel("adm");
			var oRow = oEvent.getSource().getBindingContext("adm").getObject();
			var mPicked = Object.assign({}, oAdm.getProperty("/picked"));

			if (oEvent.getParameter("selected")) {
				mPicked[oRow.ID] = true;
			} else {
				delete mPicked[oRow.ID];
			}
			this._setPicked(mPicked);
		},

		/**
		 * "Select all": every released payslip that matches the filters, including the
		 * ones not loaded yet - their IDs come from the service.
		 * @param {sap.ui.base.Event} oEvent the CheckBox select event
		 */
		onPickAll: function (oEvent) {
			if (!oEvent.getParameter("selected")) {
				this._setPicked({});
				return;
			}
			var oAdm = this.getView().getModel("adm");
			PayslipService.payslipIds(this._releasedFilter(), oAdm.getProperty("/search").trim()).then(function (aIds) {
				var mPicked = {};
				aIds.forEach(function (sId) {
					mPicked[sId] = true;
				});
				this._setPicked(mPicked);
			}.bind(this)).catch(function (oError) {
				oAdm.setProperty("/allPicked", false);
				MessageBox.error(this._text("psErrorAll"), { details: oError.message });
			}.bind(this));
		},

		_setPicked: function (mPicked) {
			var oAdm = this.getView().getModel("adm");
			var iCount = Object.keys(mPicked).length;
			oAdm.setProperty("/picked", mPicked);
			oAdm.setProperty("/pickedCount", iCount);
			oAdm.setProperty("/allPicked", iCount > 0 && iCount === oAdm.getProperty("/releasedTotal"));
			oAdm.setProperty("/rows", oAdm.getProperty("/rows").map(function (oRow) {
				return Object.assign({}, oRow, { picked: !!mPicked[oRow.ID] });
			}));
			this._recallTexts();
		},

		/**
		 * The wording of "Select all", the count ticked and the recall dialog's title.
		 */
		_recallTexts: function () {
			var oAdm = this.getView().getModel("adm");
			var iReleased = oAdm.getProperty("/releasedTotal");
			var iCount = oAdm.getProperty("/pickedCount");
			var bMore = oAdm.getProperty("/rows").length < oAdm.getProperty("/total");

			oAdm.setProperty("/selectAllText", (iReleased === 1 ? this._text("psSelectAllOne") : this._text("psSelectAll", [iReleased])) +
				(bMore ? " " + this._text("psIncludingHidden") : ""));
			oAdm.setProperty("/selectedText", this._text("psSelectedCount", [iCount]));
			oAdm.setProperty("/recallTitle", iCount === 1 ? this._text("psRecallTitleOne") : this._text("psRecallTitle", [iCount]));
		},

		onRecallPicked: function () {
			this.getView().getModel("adm").setProperty("/recallReason", "");
			this._recallDialog().then(function (oDialog) {
				oDialog.open();
			});
		},

		onCancelRecall: function () {
			this._recallDialog().then(function (oDialog) {
				oDialog.close();
			});
		},

		/**
		 * Recalls the ticked payslips with the reason given. They are hidden from their
		 * owners at once; each owner is told it is being corrected, not why.
		 */
		onConfirmRecall: function () {
			var oAdm = this.getView().getModel("adm");
			var sReason = oAdm.getProperty("/recallReason").trim();
			if (!sReason) {
				MessageBox.warning(this._text("psRecallNeedsReason"));
				return;
			}
			var aIds = Object.keys(oAdm.getProperty("/picked"));
			var oViewModel = this.getView().getModel("psView");

			oViewModel.setProperty("/busy", true);
			PayslipService.recall(aIds, sReason).then(function (oResult) {
				this.onCancelRecall();
				MessageToast.show(oResult.recalled === 1 ? this._text("psRecalledOne") : this._text("psRecalled", [oResult.recalled]));
				this._loadAll();
			}.bind(this)).catch(function (oError) {
				MessageBox.error(this._text("psErrorRecall"), { details: oError.message });
			}.bind(this)).finally(function () {
				oViewModel.setProperty("/busy", false);
			});
		},

		/**
		 * Opens someone else's payslip. The service records the opening in the activity
		 * log; the name check is skipped, as the admin is not the owner.
		 * @param {sap.ui.base.Event} oEvent the View button's press
		 */
		onViewAnyPayslip: function (oEvent) {
			var oRow = oEvent.getSource().getBindingContext("adm").getObject();
			this.getView().setModel(new JSONModel({
				ID: oRow.ID,
				admin: true,
				title: oRow.name + ", " + oRow.period + (oRow.extra ? " (" + oRow.extra + ")" : ""),
				checked: this._text("psAdminViewNote"),
				stripType: "Information",
				url: PayslipService.adminPayslipUrl(oRow.ID)
			}), "psViewer");
			this._viewer().then(function (oDialog) {
				oDialog.open();
			});
		},

		/**
		 * A payslip that needs a person is fixed on Upload and release.
		 */
		onReviewPayslip: function (oEvent) {
			var oRow = oEvent.getSource().getBindingContext("adm").getObject();
			var oViewModel = this.getView().getModel("psView");
			oViewModel.setProperty("/tab", "upload");
			oViewModel.setProperty("/tabTitle", this._text("psTabUpload"));
			this._loadUpload();
			this._loadExceptions(oRow.ID);
		},

		_recallDialog: function () {
			if (!this._pRecallDialog) {
				this._pRecallDialog = Fragment.load({
					id: this.getView().getId(),
					name: "bsx.hrx.hrx2026.fragment.PayslipRecallDialog",
					controller: this
				}).then(function (oDialog) {
					this.getView().addDependent(oDialog);
					return oDialog;
				}.bind(this));
			}
			return this._pRecallDialog;
		},

		/* =========================================================== */
		/* Activity log (payslip admins)                               */
		/* =========================================================== */

		/**
		 * Reads the Activity log, newest first: from the start, or the next lot after
		 * the entries already shown (Show more).
		 * @param {boolean} bMore true to add the next lot
		 */
		_loadLog: function (bMore) {
			var oLog = this.getView().getModel("log");
			var aRows = bMore ? oLog.getProperty("/rows") : [];
			var oViewModel = this.getView().getModel("psView");

			oViewModel.setProperty("/busy", true);
			PayslipService.activityLog({
				action: oLog.getProperty("/action"),
				search: oLog.getProperty("/search").trim(),
				skip: aRows.length,
				top: PAGE_SIZE
			}).then(function (oPage) {
				oLog.setProperty("/rows", aRows.concat(oPage.rows.map(function (oEntry) {
					return {
						when: formatter.dateTime(oEntry.At),
						by: oEntry.By,
						action: oEntry.Action,
						state: LOG_ACTIONS[oEntry.Action] || "None",
						detail: oEntry.Detail
					};
				})));
				oLog.setProperty("/total", oPage.count);
				oLog.setProperty("/totalText", this._text(oPage.count === 1 ? "psLogOne" : "psLogCount", [oPage.count]));
			}.bind(this)).catch(function (oError) {
				MessageBox.error(this._text("psErrorLog"), { details: oError.message });
			}.bind(this)).finally(function () {
				oViewModel.setProperty("/busy", false);
			});
		},

		onLogSearch: function () {
			this._loadLog(false);
		},

		onLogFilterChange: function () {
			this._loadLog(false);
		},

		onLogShowMore: function () {
			this._loadLog(true);
		},

		/* =========================================================== */
		/* helpers                                                     */
		/* =========================================================== */

		/**
		 * Saves one payslip, under the name the service gives it.
		 * @param {string} sId the payslip's ID
		 * @param {boolean} [bAdmin] true for someone else's, opened as a payslip admin
		 */
		_download: function (sId, bAdmin) {
			var oViewModel = this.getView().getModel("psView");
			oViewModel.setProperty("/busy", true);
			(bAdmin ? PayslipService.adminPayslipFile(sId) : PayslipService.payslipFile(sId)).then(this._save.bind(this)).catch(function (oError) {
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
