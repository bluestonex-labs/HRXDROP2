sap.ui.define([
	"sap/ui/core/mvc/Controller",
	"sap/ui/model/json/JSONModel",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"sap/m/Text",
	"sap/m/HBox",
	"sap/m/VBox",
	"sap/m/Button",
	"sap/ui/core/CustomData",
	"sap/ui/core/Fragment",
	"../model/CurrentUser",
	"../model/SicknessPolicy",
	"../model/TimesheetReport",
	"../model/TimesheetReportService",
	"../model/formatter",
	"../model/Mail"
], function (Controller, JSONModel, MessageBox, MessageToast, Text, HBox, VBox, Button, CustomData, Fragment, CurrentUser, SicknessPolicy, TimesheetReport, TimesheetReportService, formatter, Mail) {
	"use strict";

	var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
	var LONG_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
		"October", "November", "December"];

	// The prototype's chart palette, in the order slices take it.
	var COLORS = ["#26AAE2", "#756EE5", "#C43FF6", "#2DD4BF", "#E5B159", "#E5484D"];

	// Our own company, which always takes the first (brand blue) colour.
	var OWN_COMPANY = /bluestonex/i;

	// A Select shows nothing for an item keyed "", so "All" has a key of its own.
	var ALL = "__all";

	// The "External clients only" tick box at the top of the Customer list: a
	// shortcut that ticks every customer except our own company.
	var EXTERNAL = "__external";

	// The "Billable projects only" tick box at the top of the Project list: a
	// shortcut that ticks every billable project (not internal, not free of
	// charge) that is still open for booking.
	var BILLABLE = "__billable";

	// The Timesheet reporting tabs. Utilisation ("util") is a page of its own.
	var REPORT_TABS = ["assign", "days", "break", "sub"];

	// The design's colour bands, as the page's CSS names them.
	var STATE_KEYS = { Success: "ok", Warning: "warn", Error: "crit" };

	var iso = SicknessPolicy.isoDate;

	// Utilisation's Show choices and their texts
	var SHOW_TEXT_KEYS = {
		incomplete: "trShowIncomplete",
		bill: "trShowBillable",
		nonbill: "trShowNonBillable",
		u50: "trShowUnder50",
		u80: "trShowUnder80"
	};
	var parseDay = SicknessPolicy.parseDay;

	return Controller.extend("bsx.hrx.hrx2026.controller.TimesheetReport", {

		formatter: formatter,

		/* =========================================================== */
		/* lifecycle                                                   */
		/* =========================================================== */

		onInit: function () {
			this.setModel(new JSONModel({
				tab: "assign",
				utilMode: false,
				// Timesheet reporting is for HR admins; Utilisation for every manager
				canSee: false,
				loading: false,
				weekLoading: false,
				progressText: "",
				failedText: "",
				// userType: S staff (employees, the default), C contractors, ALL everyone
				filters: { ClientKeys: [], ProjectKeys: [], EmpIDs: [], userType: "S" },
				period: {},
				month: {},
				drill: "",
				// Billing by assignment: one row per person, most billed first
				assign: { q: "", work: "all", sort: "total" },
				// Who's submitted has a period of its own: a week, this one to start with
				sub: { q: "", billableOnly: false, from: "", to: "", thisWeek: true, atLatest: true },
				// Show: the ticked criteria, all of which a person must meet (none is everyone)
				util: { shows: [], showText: "", EmpIDs: [], peopleText: "" },
				// Export on Timesheet breakdown: file type (csv, xlsx, pdf) and its two settings
				export: { type: "xlsx", flat: false, appendix: true }
			}), "trView");

			this.setModel(new JSONModel({
				customers: [], projects: [], people: [],
				assign: { rows: [], kpis: {}, hint: "", expandText: "" },
				days: { slices: [], top: [], pieHtml: "" },
				brk: { customers: 0, hint: "", expandText: "" },
				sub: { rows: [] },
				util: { rows: [] }
			}), "tr");

			// Open assignments and customers survive a reload or a filter change.
			this._mOpenAssign = {};
			this._mOpenCustomer = {};
			// Projects opened in Timesheet breakdown, to show their bookings' comments
			this._mOpenProject = {};
			// Slices unticked in the donut's legend, keyed by the drill they belong to
			// ("" for the customers, a customer's key for its projects) and the slice
			this._mHiddenSlices = {};
			this._oCache = null;
			this._aWeek = null;
			this._iLoad = 0;

			// A click anywhere on an assignment's row opens it, as on the prototype -
			// the chevron button is the keyboard route to the same thing.
			this.byId("trAssignList").addEventDelegate({
				onclick: function (oEvent) {
					var oTarget = oEvent.target;
					if (oTarget.closest(".sapMBtn") || oTarget.closest(".hrxTsAsgSub")) {
						return;
					}
					// The nearest row clicked: a person, or one of their assignments
					var oRow = oTarget.closest(".hrxTsAsg, .hrxTsAsgPerson");
					if (oRow) {
						this._toggleAssign(oRow.getAttribute("data-key"));
					}
				}
			}, this);

			// A click on a donut segment drills into it, as a click on its name does.
			// Listened for on the card rather than the chart: the chart's markup is swapped
			// out whenever its data changes, and a listener on it went with it.
			this.byId("trPieCard").addEventDelegate({
				// Hovering a segment shows which customer (or project) it is
				onmouseover: function (oEvent) {
					var oWedge = oEvent.target.closest && oEvent.target.closest(".hrxTsDonut [data-label]");
					var oWrap = oEvent.target.closest && oEvent.target.closest(".hrxTsDonutWrap");
					var oTip = oWrap && oWrap.querySelector(".hrxTsDonutTip");
					if (!oTip) {
						return;
					}
					if (!oWedge) {
						oTip.hidden = true;
						return;
					}
					var oBox = oWrap.getBoundingClientRect();
					var fX = oEvent.clientX - oBox.left;
					oTip.textContent = oWedge.getAttribute("data-label");
					oTip.hidden = false;
					// Beside the pointer, on whichever side has room in the card
					oTip.style.left = (fX + 12 + oTip.offsetWidth > oBox.width ? Math.max(0, fX - 12 - oTip.offsetWidth) : fX + 12) + "px";
					oTip.style.top = (oEvent.clientY - oBox.top + 12) + "px";
				},
				onmouseout: function (oEvent) {
					var oWrap = oEvent.target.closest && oEvent.target.closest(".hrxTsDonutWrap");
					var oTip = oWrap && oWrap.querySelector(".hrxTsDonutTip");
					if (oTip && !(oEvent.relatedTarget && oEvent.relatedTarget.closest && oEvent.relatedTarget.closest(".hrxTsDonut [data-label]"))) {
						oTip.hidden = true;
					}
				},
				onclick: function (oEvent) {
					var oWedge = oEvent.target.closest && oEvent.target.closest(".hrxTsDonut [data-i]");
					if (oWedge) {
						this._drill(parseInt(oWedge.getAttribute("data-i"), 10));
					}
				}
			}, this);

			this.getOwnerComponent().getRouter().getRoute("timesheetreport")
				.attachPatternMatched(this._onRouteMatched, this);
		},

		_onRouteMatched: function (oEvent) {
			// The side rail opens this view as Timesheet reporting (?tab=assign) or as
			// Utilisation (?tab=util); the home dashboard links straight to a tab (?tab=sub).
			var oQuery = oEvent.getParameter("arguments")["?query"] || {};
			var oViewModel = this.getModel("trView");
			var bUtil = oQuery.tab === "util";

			oViewModel.setProperty("/utilMode", bUtil);
			if (bUtil) {
				oViewModel.setProperty("/tab", "util");
			} else if (REPORT_TABS.indexOf(oQuery.tab) !== -1) {
				oViewModel.setProperty("/tab", oQuery.tab);
			} else if (oViewModel.getProperty("/tab") === "util") {
				oViewModel.setProperty("/tab", "assign");
			}

			CurrentUser.ready(this.getOwnerComponent()).then(function (oProfile) {
				this._oProfile = oProfile;
				this._sOrgId = oProfile.orgId;

				var bCanSee = oProfile.isAdmin || (bUtil && oProfile.isManager);
				oViewModel.setProperty("/canSee", bCanSee);
				if (!bCanSee) {
					return;
				}
				if (!this.getModel("trView").getProperty("/period/from")) {
					this._setThisMonth();
				}
				this._setMonth();
				this._load(false);
			}.bind(this));
		},

		/* =========================================================== */
		/* periods                                                     */
		/* =========================================================== */

		/**
		 * @param {number} iBack 0 for this financial year (to today), 1 for the last
		 */
		_setYear: function (iBack) {
			var oToday = new Date();
			var oYear = SicknessPolicy.fiscalYear(SicknessPolicy.fiscalYearOf(oToday).startYear - iBack);
			var oTo = iBack ? oYear.end : oToday;

			this._setPeriod(oYear.start, oTo, this.getText(iBack ? "trLastYearTitle" : "trThisYearTitle"));
		},

		/**
		 * The period both pages open on: this month, from the 1st to today.
		 */
		_setThisMonth: function () {
			var oToday = new Date();
			this._setPeriod(new Date(oToday.getFullYear(), oToday.getMonth(), 1), oToday, this.getText("trThisMonthTitle"));
		},

		_setPeriod: function (oFrom, oTo, sTitle) {
			var oDates = this.byId("trPeriod");
			oDates.setDateValue(oFrom);
			oDates.setSecondDateValue(oTo);

			this.getModel("trView").setProperty("/period", {
				from: iso(oFrom),
				to: iso(oTo),
				label: this._rangeText(iso(oFrom), iso(oTo)),
				title: sTitle
			});
		},

		_setMonth: function () {
			var oToday = new Date();
			var oStart = new Date(oToday.getFullYear(), oToday.getMonth(), 1);
			var oEnd = new Date(oToday.getFullYear(), oToday.getMonth() + 1, 0);

			this.getModel("trView").setProperty("/month", {
				from: iso(oStart),
				to: iso(oEnd),
				label: LONG_MONTHS[oToday.getMonth()] + " " + oToday.getFullYear()
			});
		},

		/* =========================================================== */
		/* data loading                                                */
		/* =========================================================== */

		/**
		 * Reads everybody's timesheets for the period and the current month, unless
		 * they are already held. Timesheets are read one person at a time (see
		 * TimesheetReportService), so a period inside what is already loaded is
		 * answered from memory.
		 * @param {boolean} bForce true to read again even when the period is held
		 * @returns {Promise} resolved once the page is drawn
		 */
		_load: function (bForce) {
			var oViewModel = this.getModel("trView");
			var oPeriod = oViewModel.getProperty("/period");
			var oMonth = oViewModel.getProperty("/month");
			var sFrom = oPeriod.from < oMonth.from ? oPeriod.from : oMonth.from;
			var sTo = oPeriod.to > oMonth.to ? oPeriod.to : oMonth.to;
			var oCache = this._oCache;

			if (!bForce && oCache && oCache.from <= sFrom && oCache.to >= sTo) {
				this._render();
				return Promise.resolve();
			}

			var iLoad = ++this._iLoad;
			var oModel = this.getOwnerComponent().getModel();

			oViewModel.setProperty("/loading", true);
			oViewModel.setProperty("/progressText", this.getText("trLoadingPeople"));

			if (bForce || !this._pPeople) {
				this._pPeople = TimesheetReportService.loadPeople(oModel, this._sOrgId);
			}
			// A manager who is not an HR admin sees only their own direct reports' time
			var oProfile = this._oProfile;

			return this._pPeople.then(function (aPeople) {
				return TimesheetReportService.loadBookings(aPeople, this._sOrgId, sFrom, sTo, function (iDone, iOf) {
					if (iLoad === this._iLoad) {
						oViewModel.setProperty("/progressText", this.getText("trLoadingProgress", [iDone, iOf]));
					}
				}.bind(this));
			}.bind(this)).then(function (oResult) {
				if (iLoad !== this._iLoad) {
					return;
				}
				return this._pPeople.then(function (aPeople) {
					var mMyReports = {};
					aPeople.forEach(function (oPerson) {
						if (oProfile.empID && oPerson.ManagerID === oProfile.empID) {
							mMyReports[oPerson.EmpID] = true;
						}
					});
					this._mMyReports = oProfile.isAdmin ? null : mMyReports;
					return oProfile.isAdmin ? oResult : Object.assign({}, oResult, {
						bookings: oResult.bookings.filter(function (oBooking) {
							return mMyReports[oBooking.EmpID];
						})
					});
				}.bind(this));
			}.bind(this)).then(function (oResult) {
				if (!oResult || iLoad !== this._iLoad) {
					return;
				}
				this._oCache = { from: sFrom, to: sTo, bookings: oResult.bookings };
				oViewModel.setProperty("/failedText", oResult.failed.length ? this.getText("trFailed", [
					oResult.failed.length,
					oResult.failed.map(function (oPerson) {
						return oPerson.Name;
					}).join(", ")
				]) : "");
				this._setStamp(this.getText("trStamp", [this._clock(new Date())]));
				this._render();
			}.bind(this)).catch(function (oError) {
				if (iLoad === this._iLoad) {
					this._pPeople = null;
					this._showError("trErrorLoad", oError);
				}
			}.bind(this)).then(function () {
				if (iLoad === this._iLoad) {
					oViewModel.setProperty("/loading", false);
				}
			}.bind(this));
		},

		/**
		 * Everybody's hours in Who's submitted's own period - one call for the whole
		 * organisation.
		 * @param {boolean} bForce true to read again
		 * @returns {Promise} resolved once the tab is drawn
		 */
		_loadWeek: function (bForce) {
			var oViewModel = this.getModel("trView");
			var oSub = oViewModel.getProperty("/sub");

			if (!oSub.from) {
				this._setSubPeriod(this._monday(new Date()));
				oSub = oViewModel.getProperty("/sub");
			}
			if (this._aWeek && !bForce && this._oWeek && this._oWeek.from === oSub.from && this._oWeek.to === oSub.to) {
				this._renderSubmitted();
				return Promise.resolve();
			}

			var oWeek = { from: oSub.from, to: oSub.to };
			this._oWeek = oWeek;

			oViewModel.setProperty("/weekLoading", true);
			return TimesheetReportService.loadWeek(oWeek.from, oWeek.to).then(function (aRows) {
				if (this._oWeek !== oWeek) {
					return;
				}
				this._aWeek = aRows;
				this._renderSubmitted();
			}.bind(this)).catch(function (oError) {
				if (this._oWeek === oWeek) {
					this._aWeek = null;
					this._showError("trErrorWeek", oError);
				}
			}.bind(this)).then(function () {
				if (this._oWeek === oWeek) {
					oViewModel.setProperty("/weekLoading", false);
				}
			}.bind(this));
		},

		/**
		 * Sets Who's submitted's period: the Monday-to-Sunday week from oFrom, or the
		 * range picked in the calendar.
		 * @param {Date} oFrom the first day
		 * @param {Date} [oTo] the last day; a week from oFrom when left out
		 */
		_setSubPeriod: function (oFrom, oTo) {
			var oViewModel = this.getModel("trView");
			var oEnd = oTo || new Date(oFrom.getFullYear(), oFrom.getMonth(), oFrom.getDate() + 6);
			var sThisMonday = iso(this._monday(new Date()));
			var sFrom = iso(oFrom);
			var sTo = iso(oEnd);

			oViewModel.setProperty("/sub/from", sFrom);
			oViewModel.setProperty("/sub/to", sTo);
			oViewModel.setProperty("/sub/thisWeek", sFrom === sThisMonday && !oTo);
			// The next-week arrow stops at this week: nothing is due further on.
			oViewModel.setProperty("/sub/atLatest", sTo >= sThisMonday);
			this._showPeriod();
		},

		/**
		 * Shows the open tab's period in the Period field: Who's submitted has its own,
		 * every other tab shares the report's.
		 */
		_showPeriod: function () {
			var oViewModel = this.getModel("trView");
			var oDates = this.byId("trPeriod");
			var bSub = oViewModel.getProperty("/tab") === "sub";
			var oPeriod = oViewModel.getProperty(bSub ? "/sub" : "/period");

			if (oPeriod.from) {
				oDates.setDateValue(parseDay(oPeriod.from));
				oDates.setSecondDateValue(parseDay(oPeriod.to));
			}
		},

		/* =========================================================== */
		/* drawing                                                     */
		/* =========================================================== */

		_render: function () {
			if (!this._oCache) {
				return;
			}
			this._renderOptions();

			switch (this.getModel("trView").getProperty("/tab")) {
				case "days":
					this._renderDays();
					break;
				case "break":
					this._renderBreakdown();
					break;
				case "sub":
					this._showPeriod();
					this._loadWeek(false);
					break;
				case "util":
					this._renderUtil();
					break;
				default:
					this._renderAssign();
			}
		},

		/**
		 * Fills the customer, project and resource pickers from what was booked, and
		 * drops any chosen project that is no longer under the chosen customers.
		 */
		_renderOptions: function () {
			var oViewModel = this.getModel("trView");
			var oFilters = this._filterValues();
			var aBookings = this._ofType(this._oCache.bookings);
			var sAll = this.getText("trAll");

			var fnOptions = function (aList, sKey, sLabel) {
				var mSeen = {};
				var aOptions = [];
				aList.forEach(function (oBooking) {
					if (!mSeen[oBooking[sKey]]) {
						mSeen[oBooking[sKey]] = true;
						aOptions.push({ key: oBooking[sKey], label: oBooking[sLabel] });
					}
				});
				// Each picker is a list of tick boxes, so there is no "All" in it: none
				// ticked is all of them.
				return aOptions.sort(function (a, b) {
					return a.label.localeCompare(b.label);
				});
			};

			// The field reads as a single pick would - All, the one name, or how many -
			// rather than as a row of tokens too long for it.
			var fnText = function (aOptions, aKeys, sManyKey) {
				var aChosen = aOptions.filter(function (oOption) {
					return aKeys.indexOf(oOption.key) !== -1;
				});
				return !aChosen.length ? sAll :
					aChosen.length === 1 ? aChosen[0].label : this.getText(sManyKey, [aChosen.length]);
			}.bind(this);

			var aCustomers = fnOptions(aBookings, "ClientKey", "ClientDesc");
			var aProjects = fnOptions(aBookings.filter(function (oBooking) {
				return !oFilters.ClientKeys.length || oFilters.ClientKeys.indexOf(oBooking.ClientKey) !== -1;
			}), "ProjectKey", "ProjectDesc");
			var aPeople = fnOptions(aBookings, "EmpID", "Name");

			// A project ticked under a customer that is no longer ticked goes.
			var aKeptProjects = oFilters.ProjectKeys.filter(function (sKey) {
				return aProjects.some(function (oOption) {
					return oOption.key === sKey;
				});
			});

			// A shortcut tick box stays ticked while exactly its keys are ticked, so it
			// unticks itself if one is unticked or another is added.
			var fnExactly = function (aShortcutKeys, aChosen) {
				return aShortcutKeys.length > 0 && aChosen.length === aShortcutKeys.length &&
					aShortcutKeys.every(function (sKey) {
						return aChosen.indexOf(sKey) !== -1;
					});
			};

			var aExternalKeys = this._externalKeys(aCustomers);
			var bExternalOnly = fnExactly(aExternalKeys, oFilters.ClientKeys);
			oViewModel.setProperty("/filters/ClientKeys", bExternalOnly ? [EXTERNAL].concat(oFilters.ClientKeys) : oFilters.ClientKeys);
			var aCustomerOptions = aExternalKeys.length ?
				[{ key: EXTERNAL, label: this.getText("trExternalOnly") }].concat(aCustomers) : aCustomers;

			// Billable projects still open for booking, among those the Project list
			// offers - not the closed ones people are only still assigned to.
			var mBillable = {};
			aBookings.forEach(function (oBooking) {
				if (oBooking.Billable && oBooking.BookingOpen) {
					mBillable[oBooking.ProjectKey] = true;
				}
			});
			this._aBillableKeys = aProjects.filter(function (oProject) {
				return !!oProject.key && mBillable[oProject.key];
			}).map(function (oProject) {
				return oProject.key;
			});
			var bBillableOnly = fnExactly(this._aBillableKeys, aKeptProjects);
			oViewModel.setProperty("/filters/ProjectKeys", bBillableOnly ? [BILLABLE].concat(aKeptProjects) : aKeptProjects);
			var aProjectOptions = this._aBillableKeys.length ?
				[{ key: BILLABLE, label: this.getText("trBillableProjectsOnly") }].concat(aProjects) : aProjects;

			var oModel = this.getModel("tr");
			oModel.setProperty("/customers", aCustomerOptions);
			oModel.setProperty("/projects", aProjectOptions);
			oModel.setProperty("/people", aPeople);
			oViewModel.setProperty("/customerText", fnText(aCustomers, oFilters.ClientKeys, "trCustomersN"));
			oViewModel.setProperty("/projectText", fnText(aProjects, aKeptProjects, "trProjectsChosenN"));
			oViewModel.setProperty("/peopleText", fnText(aPeople, oFilters.EmpIDs, "trPeopleN"));
		},

		/**
		 * @returns {object} the ticked ClientKeys, ProjectKeys and EmpIDs (none for all)
		 */
		_filterValues: function () {
			var oFilters = this.getModel("trView").getProperty("/filters");
			var fnKeys = function (aKeys) {
				return (aKeys || []).filter(function (sKey) {
					return !!sKey && sKey !== ALL && sKey !== EXTERNAL && sKey !== BILLABLE;
				});
			};
			return {
				ClientKeys: fnKeys(oFilters.ClientKeys),
				ProjectKeys: fnKeys(oFilters.ProjectKeys),
				EmpIDs: fnKeys(oFilters.EmpIDs)
			};
		},

		/**
		 * @param {Array<object>} aRows bookings, or Who's submitted rows (UserTypeKey)
		 * @returns {Array<object>} those of the chosen staff type: employees, contractors or everyone
		 */
		_ofType: function (aRows) {
			var sType = this.getModel("trView").getProperty("/filters/userType") || "ALL";
			return aRows.filter(function (oRow) {
				return sType === "ALL" || (oRow.UserType || oRow.UserTypeKey) === sType;
			});
		},

		_filtered: function () {
			return TimesheetReport.filter(this._ofType(this._oCache.bookings), this._filterValues());
		},

		_renderAssign: function () {
			var oViewModel = this.getModel("trView");
			var oPeriod = oViewModel.getProperty("/period");
			var aAll = TimesheetReport.assignments(this._filtered(), oPeriod, oViewModel.getProperty("/month"));
			var sQuery = (oViewModel.getProperty("/assign/q") || "").toLowerCase();
			var sWork = oViewModel.getProperty("/assign/work");

			var aRows = aAll.filter(function (oRow) {
				var bWork = sWork === "all" || (sWork === "bill" && oRow.Billable) || (sWork === "int" && !oRow.Billable);
				var sText = [oRow.ClientDesc, oRow.ProjectDesc, oRow.Name].concat(oRow.logs.map(function (oLog) {
					return oLog.Comment;
				})).join(" ").toLowerCase();
				return bWork && (!sQuery || sText.indexOf(sQuery) !== -1);
			}).map(function (oRow) {
				var iLogs = oRow.logs.length;
				return Object.assign(oRow, {
					open: !!this._mOpenAssign[oRow.key],
					bookingsText: iLogs ? this.getText(iLogs === 1 ? "trBooking" : "trBookings", [iLogs]) : this.getText("trNoBookingsShort"),
					projectLine: oRow.ProjectDesc + " - " + (oRow.Billable && oRow.PONo ? this._poText(oRow.PONo) : this.getText("trNoPo")),
					rateText: oRow.rate ? this._money(oRow.rate, oRow.Currency) : "—",
					monthText: oRow.month !== null ? this._money(oRow.month, oRow.Currency) : "—",
					totalText: oRow.total !== null ? this._money(oRow.total, oRow.Currency) : "—",
					logs: oRow.logs.map(function (oLog) {
						return Object.assign({}, oLog, {
							dateText: this._dayText(oLog.Date),
							hoursText: this._hours(oLog.Minutes)
						});
					}, this)
				});
			}, this);

			var aBillable = aAll.filter(function (oRow) {
				return oRow.Billable;
			});
			var mClients = {};
			aBillable.forEach(function (oRow) {
				mClients[oRow.ClientKey] = true;
			});
			var iBookings = aRows.reduce(function (iTotal, oRow) {
				return iTotal + oRow.logs.length;
			}, 0);

			// One row per person, their assignments under it when opened
			var mPeople = {};
			var aPeople = [];
			aRows.forEach(function (oRow) {
				var oPerson = mPeople[oRow.EmpID];
				if (!oPerson) {
					oPerson = mPeople[oRow.EmpID] = { key: "person|" + oRow.EmpID, EmpID: oRow.EmpID, Name: oRow.Name,
						Currency: oRow.Currency, projects: [], month: 0, total: 0, priced: false, billable: 0, logs: 0 };
					aPeople.push(oPerson);
				}
				oPerson.projects.push(oRow);
				oPerson.month += oRow.month || 0;
				oPerson.total += oRow.total || 0;
				oPerson.priced = oPerson.priced || oRow.total !== null;
				oPerson.billable += oRow.Billable ? 1 : 0;
				oPerson.logs += oRow.logs.length;
			});
			var bByTotal = oViewModel.getProperty("/assign/sort") !== "name";
			aPeople.sort(function (a, b) {
				return (bByTotal ? b.total - a.total : 0) || a.Name.localeCompare(b.Name);
			});
			aPeople.forEach(function (oPerson) {
				var iProjects = oPerson.projects.length;
				Object.assign(oPerson, {
					open: !!this._mOpenAssign[oPerson.key],
					projectsText: this.getText(iProjects === 1 ? "trOneAssignment" : "trAssignmentsN", [iProjects]),
					bookingsText: oPerson.logs ? this.getText(oPerson.logs === 1 ? "trBooking" : "trBookings", [oPerson.logs]) : this.getText("trNoBookingsShort"),
					billingText: this.getText("trBillableOfN", [oPerson.billable, iProjects]),
					monthText: oPerson.priced ? this._money(oPerson.month, oPerson.Currency) : "—",
					totalText: oPerson.priced ? this._money(oPerson.total, oPerson.Currency) : "—"
				});
			}, this);
			var bAllOpen = aPeople.length > 0 && aPeople.every(function (oPerson) {
				return oPerson.open;
			});

			this.getModel("tr").setProperty("/assign", {
				rows: aPeople,
				hint: this.getText("trAssignPeopleHint", [aPeople.length, aRows.length, iBookings]),
				expandText: this.getText(bAllOpen ? "trCollapseAll" : "trExpandAll"),
				kpis: {
					billable: aBillable.length,
					billableSub: this.getText("trOfAssignments", [aAll.length]),
					clients: Object.keys(mClients).length,
					billed: this._money(aBillable.reduce(function (fTotal, oRow) {
						return fTotal + (oRow.total || 0);
					}, 0)),
					month: this._money(aBillable.reduce(function (fTotal, oRow) {
						return fTotal + (oRow.month || 0);
					}, 0))
				}
			});
		},

		_renderDays: function () {
			var oViewModel = this.getModel("trView");
			var sDrill = oViewModel.getProperty("/drill");
			var oOverview = TimesheetReport.overview(this._filtered(), oViewModel.getProperty("/period"), sDrill);
			var fSliceTotal = oOverview.slices.reduce(function (fTotal, oSlice) {
				return fTotal + oSlice.value;
			}, 0);
			var fTop = oOverview.top.length ? oOverview.top[0].value : 1;

			// Bluestonex - our own company - is always the brand blue; other customers take
			// the rest of the palette in order. A customer's projects start from the
			// customer's own colour, so the slice clicked keeps its colour as it opens up.
			var bOwnCompany = !sDrill && oOverview.slices.some(function (oSlice) {
				return OWN_COMPANY.test(oSlice.label);
			});
			var iNext = bOwnCompany ? 1 : 0;

			var aSlices = oOverview.slices.map(function (oSlice, iIndex) {
				var iColour;
				if (sDrill) {
					iColour = ((this._iDrillColour || 0) + iIndex) % COLORS.length;
				} else if (OWN_COMPANY.test(oSlice.label)) {
					iColour = 0;
				} else {
					iColour = iNext++ % COLORS.length;
				}
				var sColor = COLORS[iColour];
				return Object.assign(oSlice, {
					index: iIndex,
					colourIndex: iColour,
					colourKey: String(iColour),
					color: sColor,
					valueText: this._num(oSlice.value),
					shown: !this._mHiddenSlices[sDrill + "|" + oSlice.key]
				});
			}, this);

			// A slice unticked in the legend leaves the donut and its total, as in the
			// SAC report - a quick sense check of the rest. Colours stay as they were.
			var aShown = aSlices.filter(function (oSlice) {
				return oSlice.shown;
			});
			fSliceTotal = aShown.reduce(function (fTotal, oSlice) {
				return fTotal + oSlice.value;
			}, 0);

			var sDrillLabel = "";
			if (sDrill) {
				var oCustomer = this._oCache.bookings.filter(function (oBooking) {
					return oBooking.ClientKey === sDrill;
				})[0];
				sDrillLabel = oCustomer ? oCustomer.ClientDesc : "";
			}

			var sTitle = sDrill ? this.getText("trProjectsAt", [sDrillLabel]) : this.getText("trDaysByCustomer");

			this.getModel("tr").setProperty("/days", {
				totalText: this._num(oOverview.total),
				billableText: this._num(oOverview.billable),
				nonBillableText: this._num(oOverview.nonBillable),
				title: sTitle,
				hint: sDrill ?
					this.getText(aSlices.length === 1 ? "trOneProject" : "trProjectsCount", [aSlices.length]) :
					this.getText("trDaysHint"),
				slices: aSlices,
				pieHtml: this._pieHtml(aShown, fSliceTotal, sTitle),
				top: oOverview.top.map(function (oProject) {
					return {
						label: oProject.label,
						valueText: this._num(oProject.value),
						width: this._width(oProject.value / fTop * 100)
					};
				}, this)
			});
		},

		/**
		 * The design's donut: a pale track with one arc per slice laid over it, from
		 * twelve o'clock clockwise, and the total days in the middle. Each arc carries
		 * its slice's index in the legend so a click on it can drill into that customer.
		 * @param {Array<object>} aSlices slices with label, value, valueText and color
		 * @param {number} fTotal the sum of the slices
		 * @param {string} sTitle what the chart shows, for screen readers
		 * @returns {string} the chart's SVG
		 */
		_pieHtml: function (aSlices, fTotal, sTitle) {
			if (!aSlices.length || !fTotal) {
				return "<div></div>";
			}
			var fnEscape = function (sText) {
				return String(sText).replace(/[&<>"]/g, function (sChar) {
					return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[sChar];
				});
			};
			var fShareBefore = 0;
			var bDrill = !!this.getModel("trView").getProperty("/drill");
			// A point on the ring, a share of the way round clockwise from twelve o'clock
			var fnPoint = function (fShare) {
				var fAngle = fShare * 2 * Math.PI - Math.PI / 2;
				return (50 + 42 * Math.cos(fAngle)).toFixed(3) + " " + (50 + 42 * Math.sin(fAngle)).toFixed(3);
			};

			// Each slice is an open arc from its own start to its own end. They used to
			// be dashes along one circle, and the dash that ended at twelve o'clock -
			// where a circle's outline starts and closes - ran a hair over the join and
			// drew a pointed corner there.
			var sArcs = aSlices.map(function (oSlice, iIndex) {
				var fShare = oSlice.value / fTotal;
				var iSlice = oSlice.index === undefined ? iIndex : oSlice.index;
				var sAttributes = "data-i=\"" + iSlice + "\" class=\"hrxTsSeg" + (bDrill ? "" : " hrxTsSegActive") + "\"" +
					" data-label=\"" + fnEscape(oSlice.label + " · " + oSlice.valueText + " days") + "\"" +
					" fill=\"none\" stroke=\"" + oSlice.color + "\" stroke-width=\"13\"";
				var sTitle = "<title>" + fnEscape(oSlice.label + ": " + oSlice.valueText + " days") + "</title>";
				var sShape;

				if (fShare >= 0.9999) {
					// One slice is the whole ring; an arc cannot start and end on one point.
					sShape = "<circle " + sAttributes + " cx=\"50\" cy=\"50\" r=\"42\">" + sTitle + "</circle>";
				} else {
					sShape = "<path " + sAttributes + " d=\"M " + fnPoint(fShareBefore) +
						" A 42 42 0 " + (fShare > 0.5 ? 1 : 0) + " 1 " + fnPoint(fShareBefore + fShare) + "\">" + sTitle + "</path>";
				}
				fShareBefore += fShare;
				return sShape;
			}).join("");

			var sTrack = "<circle cx=\"50\" cy=\"50\" r=\"42\" fill=\"none\" class=\"hrxTsDonutTrack\" stroke-width=\"13\"/>";
			var sCentre = "<text x=\"50\" y=\"49\" text-anchor=\"middle\" class=\"hrxTsDonutTotal\">" + fnEscape(this._num(fTotal)) + "</text>" +
				"<text x=\"50\" y=\"62\" text-anchor=\"middle\" class=\"hrxTsDonutUnit\">" + fnEscape(this.getText("trDaysUnit").toUpperCase()) + "</text>";

			// The hovered segment's name shows in a label beside the pointer
			return "<div class=\"hrxTsDonutWrap\"><svg viewBox=\"0 0 100 100\" class=\"hrxTsDonut\" role=\"img\" aria-label=\"" +
				fnEscape(sTitle) + "\">" + sTrack + sArcs + sCentre + "</svg><div class=\"hrxTsDonutTip\" hidden></div></div>";
		},

		/**
		 * Builds the customer/project by resource table. Its columns depend on who
		 * booked time under the current filters, so its rows are put together here
		 * rather than bound in the view: a customer row (click or chevron to open it),
		 * its projects when open - each of which opens in turn on its bookings, with
		 * who booked them and their comments - and the totals row.
		 */
		_renderBreakdown: function () {
			var oPeriod = this.getModel("trView").getProperty("/period");
			// Only projects still open for booking: closed ones would muddy the breakdown
			var aFiltered = this._filtered().filter(function (oBooking) {
				return oBooking.BookingOpen;
			});
			var oBreak = TimesheetReport.breakdown(aFiltered, oPeriod);
			var oTable = this.byId("trBreakTable");
			var iProjects = 0;

			var fnCell = function (sText, sClass) {
				var oText = new Text({ text: sText, wrapping: false, textAlign: "End" }).addStyleClass("hrxTsNum");
				return sClass ? oText.addStyleClass(sClass) : oText;
			};
			var fnDays = function (fDays) {
				return fDays ? this._num(fDays) : "–";
			}.bind(this);
			var fnRow = function (aCells, sClass) {
				return new HBox({ renderType: "Bare", items: aCells }).addStyleClass("hrxTsTr hrxTsBrkRow " + sClass);
			};

			oTable.destroyItems();

			// The header row: Customer / Project, one column per person, Totals.
			oTable.addItem(fnRow([new Text({ text: this.getText("trColCustomerProject"), wrapping: false })]
				.concat(oBreak.people.map(function (oPerson) {
					// the whole name on hover, where the column cuts it short
					return fnCell(oPerson.label).setTooltip(oPerson.label);
				}), [fnCell(this.getText("trColTotals"))]), "hrxTsTh"));

			oBreak.customers.forEach(function (oCustomer) {
				var bOpen = !!this._mOpenCustomer[oCustomer.key];
				iProjects += oCustomer.projects.length;

				var oChevron = new Button({
					type: "Transparent",
					tooltip: this.getText("trShowProjects"),
					press: this._toggleCustomer.bind(this, oCustomer.key)
				}).addStyleClass("hrxTsChev");

				var oGroup = fnRow([new HBox({
					renderType: "Bare",
					items: [
						oChevron,
						new Text({ text: oCustomer.label }),
						new Text({
							text: this.getText(oCustomer.projects.length === 1 ? "trProject1" : "trProjectsN", [oCustomer.projects.length]),
							wrapping: false
						}).addStyleClass("hrxTsGrpCount")
					]
				}).addStyleClass("hrxTsGrpName")].concat(oBreak.people.map(function (oPerson) {
					return fnCell(fnDays(oCustomer.byEmp[oPerson.EmpID]));
				}), [fnCell(this._num(oCustomer.total))]), "hrxTsGrp");

				oGroup.addCustomData(new CustomData({ key: "open", value: bOpen ? "yes" : "no", writeToDom: true }));
				// A click anywhere on the customer's row opens it, as on the design.
				oGroup.addEventDelegate({
					onclick: function (oEvent) {
						if (!oEvent.target.closest(".sapMBtn")) {
							this._toggleCustomer(oCustomer.key);
						}
					}
				}, this);
				oTable.addItem(oGroup);

				if (bOpen) {
					oCustomer.projects.forEach(function (oProject) {
						this._addBreakdownProject(oTable, oBreak, oCustomer, oProject,
							TimesheetReport.entries(aFiltered, oPeriod, oProject.key), fnRow, fnCell, fnDays);
					}, this);
				}
			}, this);

			if (oBreak.customers.length) {
				oTable.addItem(fnRow([new Text({ text: this.getText("trColTotals") })].concat(oBreak.people.map(function (oPerson) {
					return fnCell(this._num(oBreak.byEmp[oPerson.EmpID] || 0));
				}, this), [fnCell(this._num(oBreak.total))]), "hrxTsBrkTotals"));
			}

			var bAllOpen = oBreak.customers.length > 0 && oBreak.customers.every(function (oCustomer) {
				return this._mOpenCustomer[oCustomer.key];
			}, this);
			this._aBreakCustomers = oBreak.customers.map(function (oCustomer) {
				return oCustomer.key;
			});

			this.getModel("tr").setProperty("/brk", {
				customers: oBreak.customers.length,
				hint: this.getText("trBreakHint", [oBreak.customers.length, iProjects]),
				expandText: this.getText(bAllOpen ? "trCollapseAll" : "trExpandAll")
			});
		},

		/**
		 * A project's row in Timesheet breakdown (chevron or click to open it) and, when
		 * open, a row per booking: when and who, the comment under it, and its days in
		 * that person's column.
		 * @param {sap.m.VBox} oTable the breakdown table
		 * @param {object} oBreak the breakdown (for its people)
		 * @param {object} oCustomer the project's customer
		 * @param {object} oProject the project
		 * @param {Array<object>} aEntries the project's bookings (TimesheetReport.entries)
		 * @param {function} fnRow builds a row
		 * @param {function} fnCell builds a figure cell
		 * @param {function} fnDays a figure, or a dash for none
		 */
		_addBreakdownProject: function (oTable, oBreak, oCustomer, oProject, aEntries, fnRow, fnCell, fnDays) {
			var sKey = oCustomer.key + "|" + oProject.key;
			var bOpen = !!this._mOpenProject[sKey];
			var fnToggle = function () {
				this._mOpenProject[sKey] = !this._mOpenProject[sKey];
				this._renderBreakdown();
			}.bind(this);

			var oRow = fnRow([new HBox({
				renderType: "Bare",
				items: [
					new Button({
						type: "Transparent",
						tooltip: this.getText("trShowComments"),
						press: fnToggle
					}).addStyleClass("hrxTsChev"),
					new Text({ text: oProject.label }),
					new Text({
						text: this.getText(aEntries.length === 1 ? "trBooking" : "trBookings", [aEntries.length]),
						wrapping: false
					}).addStyleClass("hrxTsGrpCount")
				]
			}).addStyleClass("hrxTsProjName")].concat(oBreak.people.map(function (oPerson) {
				return fnCell(fnDays(oProject.byEmp[oPerson.EmpID]));
			}), [fnCell(this._num(oProject.total))]), "hrxTsBrkProject");

			oRow.addCustomData(new CustomData({ key: "open", value: bOpen ? "yes" : "no", writeToDom: true }));
			oRow.addEventDelegate({
				onclick: function (oEvent) {
					if (!oEvent.target.closest(".sapMBtn")) {
						fnToggle();
					}
				}
			}, this);
			oTable.addItem(oRow);

			if (!bOpen) {
				return;
			}
			aEntries.forEach(function (oEntry) {
				oTable.addItem(fnRow([new VBox({
					renderType: "Bare",
					items: [
						new Text({
							text: this.getText("trEntryWhen", [this._dayText(oEntry.Date), oEntry.Name, this._hours(oEntry.Minutes)]),
							wrapping: false
						}).addStyleClass("hrxTsEntryWhen"),
						new Text({ text: oEntry.Comment || this.getText("trNoComment") })
							.addStyleClass(oEntry.Comment ? "hrxTsEntryComment" : "hrxTsEntryComment hrxTsEntryNone")
					]
				}).addStyleClass("hrxTsEntry")].concat(oBreak.people.map(function (oPerson) {
					return fnCell(oPerson.EmpID === oEntry.EmpID ? this._num(oEntry.days) : "");
				}, this), [fnCell(this._num(oEntry.days))]), "hrxTsBrkEntry"));
			}, this);
		},

		/* =========================================================== */
		/* Timesheet breakdown export                                  */
		/* =========================================================== */

		/**
		 * Export, next to Expand / Collapse all: asks for the file type and settings.
		 */
		onExportBreakdown: function () {
			if (!this._pExportDialog) {
				this._pExportDialog = Fragment.load({
					id: this.getView().getId(),
					name: "bsx.hrx.hrx2026.fragment.TimesheetExportDialog",
					controller: this
				}).then(function (oDialog) {
					this.getView().addDependent(oDialog);
					return oDialog;
				}.bind(this));
			}
			this._pExportDialog.then(function (oDialog) {
				oDialog.open();
			});
		},

		onCancelExport: function () {
			this.byId("trExportDialog").close();
		},

		/**
		 * Makes the file: what the breakdown shows under the filters chosen, every
		 * customer and project, and the bookings (with comments) of projects that are
		 * opened. CSV and Excel are saved straight away; PDF opens the browser's print
		 * window, where "Save as PDF" is chosen.
		 */
		onConfirmExport: function () {
			var oOptions = this.getModel("trView").getProperty("/export");
			var oPeriod = this.getModel("trView").getProperty("/period");
			var oTable = this._exportTable(oOptions.flat);
			var aFilters = oOptions.appendix ? this._exportFilters() : [];
			var sFileName = this.getText("trExportFileName", [oPeriod.from, oPeriod.to]);

			this.byId("trExportDialog").close();
			if (!oTable.rows.length) {
				MessageToast.show(this.getText("trExportNothing"));
				return;
			}
			if (oOptions.type === "csv") {
				this._downloadCsv(oTable, aFilters, sFileName);
			} else if (oOptions.type === "xlsx") {
				this._downloadXlsx(oTable, aFilters, sFileName, oOptions.flat);
			} else {
				this._printPdf(oTable, aFilters, oPeriod.label);
			}
		},

		/**
		 * The breakdown as rows for a file. Not flattened: a row per customer, its
		 * projects under it and, for an opened project, its bookings under that, then the
		 * totals - as on screen. Flattened: a row per project and per booking with its
		 * customer (and project) filled in on every row, and no total rows, so the file
		 * can be filtered and summed without counting anything twice.
		 * @param {boolean} bFlat flatten the hierarchy
		 * @returns {{columns: Array<{key: string, label: string, num: boolean}>, rows: Array<{level: number, kind: string, cells: object}>}} the table
		 */
		_exportTable: function (bFlat) {
			var oPeriod = this.getModel("trView").getProperty("/period");
			var aFiltered = this._filtered().filter(function (oBooking) {
				return oBooking.BookingOpen;
			});
			var oBreak = TimesheetReport.breakdown(aFiltered, oPeriod);
			var aRows = [];
			var fnDays = function (mByEmp, fTotal) {
				var oCells = { total: Math.round(fTotal * 100) / 100 };
				oBreak.people.forEach(function (oPerson, iIndex) {
					oCells["p" + iIndex] = mByEmp[oPerson.EmpID] ? Math.round(mByEmp[oPerson.EmpID] * 100) / 100 : null;
				});
				return oCells;
			};

			oBreak.customers.forEach(function (oCustomer) {
				if (!bFlat) {
					aRows.push({ level: 0, kind: "customer",
						cells: Object.assign({ customer: oCustomer.label }, fnDays(oCustomer.byEmp, oCustomer.total)) });
				}
				oCustomer.projects.forEach(function (oProject) {
					aRows.push({ level: 1, kind: "project", cells: Object.assign({
						row: this.getText("trExportRowProject"),
						customer: bFlat ? oCustomer.label : "",
						project: oProject.label
					}, fnDays(oProject.byEmp, oProject.total)) });

					if (!this._mOpenProject[oCustomer.key + "|" + oProject.key]) {
						return;
					}
					TimesheetReport.entries(aFiltered, oPeriod, oProject.key).forEach(function (oEntry) {
						var mByEmp = {};
						mByEmp[oEntry.EmpID] = oEntry.days;
						aRows.push({ level: 2, kind: "booking", cells: Object.assign({
							row: this.getText("trExportRowBooking"),
							customer: bFlat ? oCustomer.label : "",
							project: bFlat ? oProject.label : "",
							date: oEntry.Date,
							person: oEntry.Name,
							hours: this._hours(oEntry.Minutes),
							comment: oEntry.Comment || ""
						}, fnDays(mByEmp, oEntry.days)) });
					}, this);
				}, this);
			}, this);

			if (!bFlat && aRows.length) {
				aRows.push({ level: 0, kind: "totals",
					cells: Object.assign({ customer: this.getText("trColTotals") }, fnDays(oBreak.byEmp, oBreak.total)) });
			}

			// The booking columns only when a project is opened
			var bBookings = aRows.some(function (oRow) {
				return oRow.kind === "booking";
			});
			var aColumns = (bFlat ? [{ key: "row", label: this.getText("trExportColRow") }] : []).concat([
				{ key: "customer", label: this.getText("trCustomer") },
				{ key: "project", label: this.getText("trProject") }
			], bBookings ? [
				{ key: "date", label: this.getText("trExportColDate") },
				{ key: "person", label: this.getText("trExportColPerson") },
				{ key: "hours", label: this.getText("trExportColHours") },
				{ key: "comment", label: this.getText("trExportColComment") }
			] : [], oBreak.people.map(function (oPerson, iIndex) {
				return { key: "p" + iIndex, label: oPerson.label, num: true };
			}), [{ key: "total", label: this.getText("trColTotals"), num: true }]);

			return { columns: aColumns, rows: aRows };
		},

		/**
		 * The appendix: what the export was filtered by, and who made it when.
		 * @returns {Array<Array<string>>} label and value pairs
		 */
		_exportFilters: function () {
			var oViewModel = this.getModel("trView");
			var fnPicked = function (sId) {
				var aTexts = this.byId(sId).getSelectedItems().map(function (oItem) {
					return oItem.getText();
				});
				return aTexts.length ? aTexts.join(", ") : this.getText("trExportAll");
			}.bind(this);
			var oProfile = CurrentUser.get() || {};
			var oNow = new Date();
			return [
				[this.getText("trPeriod"), oViewModel.getProperty("/period/label")],
				[this.getText("trCustomer"), fnPicked("trCustomer")],
				[this.getText("trProject"), fnPicked("trProject")],
				[this.getText("trResource"), fnPicked("trResource")],
				[this.getText("trPeopleType"), this.byId("trPeopleType").getSelectedItem().getText()],
				[this.getText("trExportBy"), oProfile.name || oProfile.email || ""],
				[this.getText("trExportAt"), this._dayText(iso(oNow)) + " " + this._clock(oNow)]
			];
		},

		/**
		 * Saves the table as CSV: comma-separated, opens in Excel with the £ and
		 * accented names intact (UTF-8 with a byte-order mark). The filters follow
		 * after an empty line.
		 */
		_downloadCsv: function (oTable, aFilters, sFileName) {
			var fnField = function (vValue) {
				var sValue = vValue === null || vValue === undefined ? "" : String(vValue);
				return /[",\n\r]/.test(sValue) ? "\"" + sValue.replace(/"/g, "\"\"") + "\"" : sValue;
			};
			var aLines = [oTable.columns.map(function (oColumn) {
				return fnField(oColumn.label);
			}).join(",")].concat(oTable.rows.map(function (oRow) {
				return oTable.columns.map(function (oColumn) {
					var vValue = oRow.cells[oColumn.key];
					return fnField(oColumn.num && typeof vValue === "number" ? vValue.toFixed(2) : vValue);
				}).join(",");
			}));
			if (aFilters.length) {
				aLines.push("", fnField(this.getText("trExportFiltersTitle")));
				aFilters.forEach(function (aPair) {
					aLines.push(fnField(aPair[0]) + "," + fnField(aPair[1]));
				});
			}
			var oBlob = new Blob(["﻿" + aLines.join("\r\n")], { type: "text/csv;charset=utf-8" });
			var oLink = document.createElement("a");
			oLink.href = URL.createObjectURL(oBlob);
			oLink.download = sFileName + ".csv";
			document.body.appendChild(oLink);
			oLink.click();
			document.body.removeChild(oLink);
			setTimeout(URL.revokeObjectURL.bind(URL, oLink.href), 1000);
		},

		/**
		 * Saves the table as an Excel file with UI5's own spreadsheet export. Not
		 * flattened, projects and bookings are indented under their customer (Excel's
		 * outline); the filters go on a second sheet.
		 */
		_downloadXlsx: function (oTable, aFilters, sFileName, bFlat) {
			sap.ui.require(["sap/ui/export/Spreadsheet", "sap/ui/export/library"], function (Spreadsheet, exportLibrary) {
				var EdmType = exportLibrary.EdmType;
				var oSheet = new Spreadsheet({
					workbook: {
						columns: oTable.columns.map(function (oColumn) {
							return oColumn.num ?
								{ label: oColumn.label, property: oColumn.key, type: EdmType.Number, scale: 2, width: 10 } :
								{ label: oColumn.label, property: oColumn.key, type: EdmType.String,
									width: oColumn.key === "comment" ? 50 : oColumn.key === "project" ? 40 : 24, wrap: oColumn.key === "comment" };
						}),
						hierarchyLevel: bFlat ? undefined : "level",
						context: {
							title: this.getText("trTabBreakdown"),
							sheetName: this.getText("trBreakdownTitle"),
							metaSheetName: this.getText("trExportFiltersTitle"),
							metainfo: aFilters.length ? [{
								name: this.getText("trExportFiltersTitle"),
								items: aFilters.map(function (aPair) {
									return { key: aPair[0], value: aPair[1] };
								})
							}] : undefined
						}
					},
					dataSource: oTable.rows.map(function (oRow) {
						return Object.assign({ level: oRow.level }, oRow.cells);
					}),
					fileName: sFileName + ".xlsx",
					worker: false
				});
				oSheet.build().catch(function (oError) {
					MessageBox.error(this.getText("trExportFailed"), { details: oError && oError.message });
				}.bind(this)).finally(function () {
					oSheet.destroy();
				});
			}.bind(this), function (oError) {
				MessageBox.error(this.getText("trExportFailed"), { details: oError && oError.message });
			}.bind(this));
		},

		/**
		 * PDF: the table on a landscape page in a hidden frame, and the browser's print
		 * window for it, where "Save as PDF" is chosen.
		 */
		_printPdf: function (oTable, aFilters, sPeriod) {
			var fnEsc = function (vValue) {
				return String(vValue === null || vValue === undefined ? "" : vValue)
					.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
			};
			var sHead = oTable.columns.map(function (oColumn) {
				return "<th" + (oColumn.num ? " class=n" : "") + ">" + fnEsc(oColumn.label) + "</th>";
			}).join("");
			var sBody = oTable.rows.map(function (oRow) {
				return "<tr class=\"" + oRow.kind + "\">" + oTable.columns.map(function (oColumn, iIndex) {
					var vValue = oRow.cells[oColumn.key];
					var sText = oColumn.num ? (typeof vValue === "number" ? vValue.toFixed(2) : "–") : vValue;
					var sIndent = iIndex === 0 && oRow.level ? " style=\"padding-left:" + (6 + oRow.level * 14) + "px\"" : "";
					var sClass = oColumn.num ? " class=n" : oColumn.key === "date" || oColumn.key === "hours" ? " class=w" : "";
					return "<td" + sClass + sIndent + ">" + fnEsc(sText) + "</td>";
				}).join("") + "</tr>";
			}).join("");
			var sFilters = aFilters.length ? "<h2>" + fnEsc(this.getText("trExportFiltersTitle")) + "</h2><table class=f>" +
				aFilters.map(function (aPair) {
					return "<tr><th>" + fnEsc(aPair[0]) + "</th><td>" + fnEsc(aPair[1]) + "</td></tr>";
				}).join("") + "</table>" : "";
			var sHtml = "<!DOCTYPE html><html><head><meta charset=utf-8><title>" + fnEsc(this.getText("trTabBreakdown")) + "</title><style>" +
				"@page{size:A4 landscape;margin:12mm}body{font:9px Arial,sans-serif;color:#1d2d3e}" +
				"h1{font-size:14px;margin:0 0 2px}p{margin:0 0 8px;color:#556b82}h2{font-size:11px;margin:14px 0 4px}" +
				"table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #d9e0e8;padding:3px 6px;text-align:left;vertical-align:top}" +
				"thead th{background:#eef2f6}.n{text-align:right;white-space:nowrap}tr.customer td,tr.totals td{font-weight:bold;background:#f6f8fa}" +
				"tr.booking td{color:#3c4c5e}thead{display:table-header-group}tr{page-break-inside:avoid}table.f{width:auto}" +
				"</style></head><body><h1>" + fnEsc(this.getText("trTabBreakdown")) + "</h1><p>" + fnEsc(sPeriod) + "</p>" +
				"<table><thead><tr>" + sHead + "</tr></thead><tbody>" + sBody + "</tbody></table>" + sFilters + "</body></html>";

			var oFrame = document.createElement("iframe");
			oFrame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
			document.body.appendChild(oFrame);
			oFrame.contentDocument.open();
			oFrame.contentDocument.write(sHtml);
			oFrame.contentDocument.close();
			// The frame goes once the print window is closed
			oFrame.contentWindow.addEventListener("afterprint", function () {
				setTimeout(function () {
					oFrame.remove();
				}, 0);
			});
			oFrame.contentWindow.focus();
			oFrame.contentWindow.print();
		},

		_renderSubmitted: function () {
			var oViewModel = this.getModel("trView");
			var sQuery = (oViewModel.getProperty("/sub/q") || "").toLowerCase();
			// "On billable work": only people with a current billable assignment
			var mBillable = oViewModel.getProperty("/sub/billableOnly") ? (this._mBillable || {}) : null;

			var aAll = this._ofType(this._aWeek || []).filter(function (oRow) {
				return !mBillable || mBillable[oRow.UserID];
			}).map(function (oRow) {
				var bNothingDue = oRow.expectedMinutes <= 0;
				var bComplete = bNothingDue || oRow.bookedMinutes >= oRow.expectedMinutes;
				var fPct = bNothingDue ? 100 : Math.min(100, oRow.bookedMinutes / oRow.expectedMinutes * 100);
				var sState = bComplete ? "Success" : fPct >= 60 ? "Warning" : "Error";

				return Object.assign({}, oRow, {
					initials: formatter.nameInitials(oRow.Name),
					nothingDue: bNothingDue,
					complete: bComplete,
					pct: fPct,
					state: STATE_KEYS[sState],
					width: this._width(fPct),
					hoursText: this.getText("trHoursOf", [this._hours(oRow.bookedMinutes), this._hours(oRow.expectedMinutes)]),
					statusText: this.getText(bNothingDue ? "trNothingDue" : bComplete ? "trFullyBooked" :
						oRow.bookedMinutes ? "trUnderTarget" : "trNotStarted"),
					statusState: bComplete ? "ok" : oRow.bookedMinutes ? "warn" : "crit"
				});
			}, this);

			var aDue = aAll.filter(function (oRow) {
				return !oRow.nothingDue;
			});
			var iFull = aDue.filter(function (oRow) {
				return oRow.complete;
			}).length;
			var iCompliance = aDue.length ? Math.round(iFull / aDue.length * 100) : 100;

			var aRows = aAll.filter(function (oRow) {
				return !sQuery || oRow.Name.toLowerCase().indexOf(sQuery) !== -1;
			}).sort(function (a, b) {
				return (a.pct - b.pct) || a.Name.localeCompare(b.Name);
			});

			this.getModel("tr").setProperty("/sub", {
				rows: aRows,
				compliance: iCompliance,
				complianceState: iCompliance >= 90 ? "ok" : "crit",
				under: aDue.length - iFull,
				full: iFull,
				hint: this.getText("trWeekHint", [aAll.length, this._rangeText(this._oWeek.from, this._oWeek.to)])
			});
		},

		_renderUtil: function () {
			var oViewModel = this.getModel("trView");
			var aShows = oViewModel.getProperty("/util/shows") || [];
			var bIncomplete = aShows.indexOf("incomplete") !== -1;
			var aEmpIDs = oViewModel.getProperty("/util/EmpIDs") || [];
			var oPeriod = oViewModel.getProperty("/period");

			// The field reads Everyone, the one choice, or how many are ticked
			oViewModel.setProperty("/util/showText", !aShows.length ? this.getText("trShowEveryone") :
				aShows.length === 1 ? this.getText(SHOW_TEXT_KEYS[aShows[0]]) : this.getText("trShowN", [aShows.length]));

			// "Timesheets not complete" needs hours booked against hours due over the period
			if (bIncomplete && !this._utilCompliance()) {
				this._loadUtilCompliance();
				return;
			}

			// Utilisation is a share of everything a person booked, so the customer,
			// project and resource filters of Timesheet reporting do not apply here (the
			// Utilisation page has its own Employee, Period and Show).
			var aAllPeople = TimesheetReport.utilisation(this._ofType(this._oCache.bookings), oPeriod);
			var mIncomplete = {};
			if (bIncomplete) {
				// People who booked nothing at all are not in the utilisation list, so
				// they are added with nothing booked
				var mListed = {};
				aAllPeople.forEach(function (oPerson) {
					mListed[oPerson.EmpID] = true;
				});
				this._ofType(this._utilCompliance()).forEach(function (oRow) {
					var bMine = !this._mMyReports || this._mMyReports[oRow.UserID];
					if (!bMine || oRow.expectedMinutes <= 0 || oRow.bookedMinutes >= oRow.expectedMinutes) {
						return;
					}
					mIncomplete[oRow.UserID] = true;
					if (!mListed[oRow.UserID]) {
						aAllPeople.push({ EmpID: oRow.UserID, Name: oRow.Name, billable: 0, total: 0, pct: 0,
							projects: [], cost: null, margin: null, marginPct: null, Currency: "GBP" });
					}
				}, this);
			}
			var mMeets = {
				incomplete: function (oPerson) {
					return !!mIncomplete[oPerson.EmpID];
				},
				bill: function (oPerson) {
					return oPerson.billable > 0;
				},
				nonbill: function (oPerson) {
					return !oPerson.billable;
				},
				u50: function (oPerson) {
					return oPerson.pct < 50;
				},
				u80: function (oPerson) {
					return oPerson.pct < 80;
				}
			};
			var aPeople = aAllPeople.filter(function (oPerson) {
				return (!aEmpIDs.length || aEmpIDs.indexOf(oPerson.EmpID) !== -1) &&
					aShows.every(function (sShow) {
						return mMeets[sShow](oPerson);
					});
			}).sort(function (a, b) {
				// Highest utilisation first, as before
				return (b.pct - a.pct) || a.Name.localeCompare(b.Name);
			});

			var aChosen = this.getModel("tr").getProperty("/people").filter(function (oOption) {
				return aEmpIDs.indexOf(oOption.key) !== -1;
			});
			oViewModel.setProperty("/util/peopleText", !aChosen.length ? this.getText("trAll") :
				aChosen.length === 1 ? aChosen[0].label : this.getText("trPeopleN", [aChosen.length]));

			var fBillable = aPeople.reduce(function (fTotal, oPerson) {
				return fTotal + oPerson.billable;
			}, 0);
			var fTotal = aPeople.reduce(function (fSum, oPerson) {
				return fSum + oPerson.total;
			}, 0);
			var iTeam = fTotal ? Math.round(fBillable / fTotal * 100) : 0;
			var iOnBillable = aPeople.filter(function (oPerson) {
				return oPerson.billable > 0;
			}).length;

			this.getModel("tr").setProperty("/util", {
				team: iTeam,
				teamState: iTeam ? STATE_KEYS[TimesheetReport.utilState(iTeam)] : "neu",
				onBillable: iOnBillable + " / " + aPeople.length,
				billable: this._num(fBillable),
				total: this._num(fTotal),
				hint: this.getText("trUtilHint", [aPeople.length, oViewModel.getProperty("/period/label")]),
				rows: aPeople.map(function (oPerson) {
					var iCount = oPerson.projects.length;
					return Object.assign({}, oPerson, {
						billableText: this._num(oPerson.billable),
						totalText: this._num(oPerson.total),
						pctText: oPerson.pct + "%",
						costText: oPerson.cost === null ? "—" : this._money(oPerson.cost, oPerson.Currency),
						marginText: oPerson.margin === null ? "—" :
							(oPerson.margin < 0 ? "−" : "") + this._money(Math.abs(oPerson.margin), oPerson.Currency),
						marginPctText: oPerson.marginPct === null ? "" : (oPerson.marginPct < 0 ? "−" : "") + Math.abs(oPerson.marginPct) + "%",
						marginState: oPerson.margin === null ? "" : oPerson.margin < 0 ? "neg" : "pos",
						state: STATE_KEYS[TimesheetReport.utilState(oPerson.pct)],
						width: this._width(oPerson.pct),
						projectsCount: iCount === 0 ? this.getText("trNoBillableProject") :
							this.getText(iCount === 1 ? "trOneBillableProject" : "trBillableProjects", [iCount]),
						projectsText: oPerson.projects.join(", ") || "—"
					});
				}, this)
			});
		},

		/* =========================================================== */
		/* events                                                      */
		/* =========================================================== */

		onRefresh: function () {
			if (!this.getModel("trView").getProperty("/canSee")) {
				return;
			}
			this._setMonth();
			this._load(true).then(function () {
				if (this._aWeek) {
					this._loadWeek(true);
				}
				MessageToast.show(this.getText("trRefreshed"));
			}.bind(this));
		},

		/**
		 * One of the Timesheet reporting tabs was pressed: its key is in the button's
		 * "tab" custom data.
		 * @param {sap.ui.base.Event} oEvent the button press event
		 */
		onTabPress: function (oEvent) {
			this.getModel("trView").setProperty("/tab", oEvent.getSource().data("tab"));
			this._showPeriod();
			this._render();
		},

		/**
		 * Ticking "External clients only" ticks every customer except Bluestonex;
		 * unticking it clears the customers again. Other ticks are left to the list.
		 * @param {sap.ui.base.Event} oEvent selectionChange of the Customer list
		 */
		onCustomerSelectionChange: function (oEvent) {
			var oItem = oEvent.getParameter("changedItem");
			if (!oItem || oItem.getKey() !== EXTERNAL) {
				return;
			}
			var aKeys = oEvent.getParameter("selected") ?
				[EXTERNAL].concat(this._externalKeys(this.getModel("tr").getProperty("/customers"))) : [];
			this.getModel("trView").setProperty("/filters/ClientKeys", aKeys);
		},

		/**
		 * Ticking "Billable projects only" ticks every billable project still open for booking;
		 * unticking it clears the projects again. Other ticks are left to the list.
		 * @param {sap.ui.base.Event} oEvent selectionChange of the Project list
		 */
		onProjectSelectionChange: function (oEvent) {
			var oItem = oEvent.getParameter("changedItem");
			if (!oItem || oItem.getKey() !== BILLABLE) {
				return;
			}
			var aKeys = oEvent.getParameter("selected") ? [BILLABLE].concat(this._aBillableKeys || []) : [];
			this.getModel("trView").setProperty("/filters/ProjectKeys", aKeys);
		},

		/**
		 * @param {Array<object>} aCustomers the Customer list's options
		 * @returns {Array<string>} the keys of the customers that are not our own company
		 */
		_externalKeys: function (aCustomers) {
			return aCustomers.filter(function (oCustomer) {
				// A customer with no key (a project with no client) can't be filtered on
				return !!oCustomer.key && oCustomer.key !== EXTERNAL && !OWN_COMPANY.test(oCustomer.label);
			}).map(function (oCustomer) {
				return oCustomer.key;
			});
		},

		onFilterChange: function () {
			this.getModel("trView").setProperty("/drill", "");
			this._render();
		},

		onPeriodChange: function () {
			var oDates = this.byId("trPeriod");
			var oFrom = oDates.getDateValue();
			if (this.getModel("trView").getProperty("/tab") === "sub") {
				if (oFrom) {
					this._setSubPeriod(oFrom, oDates.getSecondDateValue() || oFrom);
				} else {
					this._setSubPeriod(this._monday(new Date()));
				}
				this._loadWeek(false);
				return;
			}
			if (!oFrom) {
				this._setThisMonth();
			} else {
				this._setPeriod(oFrom, oDates.getSecondDateValue() || oFrom, this.getText("trSelectedPeriod"));
			}
			this._load(false);
		},

		onThisYear: function () {
			this._setYear(0);
			this._load(false);
		},

		onLastYear: function () {
			this._setYear(1);
			this._load(false);
		},

		onClear: function () {
			var oViewModel = this.getModel("trView");
			oViewModel.setProperty("/filters", { ClientKeys: [], ProjectKeys: [], EmpIDs: [], userType: "S" });
			oViewModel.setProperty("/drill", "");
			this._mHiddenSlices = {};
			oViewModel.setProperty("/assign", { q: "", work: "all", sort: "total" });
			oViewModel.setProperty("/sub/q", "");
			oViewModel.setProperty("/sub/billableOnly", false);
			oViewModel.setProperty("/util/shows", []);
			this._setThisMonth();
			this._setSubPeriod(this._monday(new Date()));
			this._load(false);
		},

		/**
		 * Who's submitted's arrows: the week before or after the one shown (from the
		 * start of a longer range picked in the calendar).
		 * @param {sap.ui.base.Event} oEvent the button press event; "step" is -1 or 1
		 */
		onSubWeek: function (oEvent) {
			var iStep = parseInt(oEvent.getSource().data("step"), 10);
			var oMonday = this._monday(parseDay(this.getModel("trView").getProperty("/sub/from")));
			this._setSubPeriod(new Date(oMonday.getFullYear(), oMonday.getMonth(), oMonday.getDate() + 7 * iStep));
			this._loadWeek(false);
		},

		onAssignSearch: function () {
			this._renderAssign();
		},

		onToggleAssign: function (oEvent) {
			this._toggleAssign(oEvent.getSource().getBindingContext("tr").getProperty("key"));
		},

		_toggleAssign: function (sKey) {
			if (!sKey) {
				return;
			}
			this._mOpenAssign[sKey] = !this._mOpenAssign[sKey];
			this._renderAssign();
		},

		/**
		 * Opens (or closes) every person's assignments; each assignment's bookings stay
		 * as they were.
		 */
		onExpandAllAssign: function () {
			var aPeople = this.getModel("tr").getProperty("/assign/rows");
			var bOpen = !aPeople.every(function (oPerson) {
				return oPerson.open;
			});
			aPeople.forEach(function (oPerson) {
				this._mOpenAssign[oPerson.key] = bOpen;
			}, this);
			this._renderAssign();
		},

		/**
		 * A legend row's tick box: the slice in or out of the donut.
		 * @param {sap.ui.base.Event} oEvent the check box's select event
		 */
		onSliceToggle: function (oEvent) {
			var oSlice = oEvent.getSource().getBindingContext("tr").getObject();
			var sKey = this.getModel("trView").getProperty("/drill") + "|" + oSlice.key;
			if (oEvent.getParameter("selected")) {
				delete this._mHiddenSlices[sKey];
			} else {
				this._mHiddenSlices[sKey] = true;
			}
			this._renderDays();
		},

		onSliceSelect: function (oEvent) {
			var sPath = oEvent.getSource().getBindingContext("tr").getPath();
			this._drill(parseInt(sPath.split("/").pop(), 10));
		},

		_drill: function (iIndex) {
			var oViewModel = this.getModel("trView");
			var oSlice = this.getModel("tr").getProperty("/days/slices/" + iIndex);
			if (oViewModel.getProperty("/drill") || !oSlice) {
				return;
			}
			this._iDrillColour = oSlice.colourIndex || 0;
			oViewModel.setProperty("/drill", oSlice.key);
			this._renderDays();
		},

		onAllCustomers: function () {
			this.getModel("trView").setProperty("/drill", "");
			this._renderDays();
		},

		_toggleCustomer: function (sKey) {
			this._mOpenCustomer[sKey] = !this._mOpenCustomer[sKey];
			this._renderBreakdown();
		},

		onExpandAllBreakdown: function () {
			var aKeys = this._aBreakCustomers || [];
			var bOpen = !aKeys.every(function (sKey) {
				return this._mOpenCustomer[sKey];
			}, this);
			aKeys.forEach(function (sKey) {
				this._mOpenCustomer[sKey] = bOpen;
			}, this);
			this._renderBreakdown();
		},

		/**
		 * "On billable work" ticked or unticked: reads who is on billable work the first
		 * time, then narrows All employees (and its figures) to them.
		 */
		onSubBillable: function () {
			if (!this.getModel("trView").getProperty("/sub/billableOnly") || this._mBillable) {
				this._renderSubmitted();
				return;
			}
			this.getModel("trView").setProperty("/weekLoading", true);
			TimesheetReportService.loadBillableAssignees().then(function (mBillable) {
				this._mBillable = mBillable;
				this._renderSubmitted();
			}.bind(this)).catch(function (oError) {
				this.getModel("trView").setProperty("/sub/billableOnly", false);
				this._showError("trErrorBillable", oError);
			}.bind(this)).then(function () {
				this.getModel("trView").setProperty("/weekLoading", false);
			}.bind(this));
		},

		onSubSearch: function () {
			this._renderSubmitted();
		},

		onRefreshWeek: function () {
			this._loadWeek(true).then(function () {
				MessageToast.show(this.getText("trWeekRefreshed", [this.getModel("tr").getProperty("/sub/compliance")]));
			}.bind(this));
		},

		/**
		 * Reminds one person to complete their timesheet: sent by the HRX service, or a
		 * draft in the admin's own mail app where it cannot send.
		 * @param {sap.ui.base.Event} oEvent the button press event
		 */
		/**
		 * Opens a reminder in Outlook, addressed to the person, there and then (opening
		 * it from the click itself means the browser does not block the new tab).
		 * @param {sap.ui.base.Event} oEvent the Remind button's press event
		 */
		onRemind: function (oEvent) {
			var oRow = oEvent.getSource().getBindingContext("tr").getObject();
			if (!oRow.Email) {
				MessageBox.error(this.getText("trNoEmail", [oRow.Name]));
				return;
			}
			Mail.open({
				to: oRow.Email,
				subject: this._remindSubject(),
				body: this.getText("trRemindBody", [oRow.Name.split(/\s+/)[0], this._weekText(),
					this._hours(oRow.bookedMinutes), this._hours(oRow.expectedMinutes)])
			});
		},

		/**
		 * Opens one reminder for everybody under target; the recipients can be checked
		 * and changed before Outlook opens with them in To.
		 */
		onRemindAll: function () {
			var aUnder = ((this._aWeek && this.getModel("tr").getProperty("/sub/rows")) || []).filter(function (oRow) {
				return !oRow.complete && oRow.Email;
			});
			if (!aUnder.length) {
				MessageToast.show(this.getText("trNoReminders"));
				return;
			}
			Mail.open({
				bcc: aUnder.map(function (oRow) {
					return oRow.Email;
				}).join(","),
				subject: this._remindSubject(),
				body: this.getText("trRemindAllBody", [this._weekText()])
			});
		},

		onUtilShow: function () {
			this._renderUtil();
		},

		/**
		 * @returns {Array<object>|null} hours booked against hours due for everyone over
		 * the Utilisation period (up to today), once loaded for that period
		 */
		_utilCompliance: function () {
			var oPeriod = this.getModel("trView").getProperty("/period");
			var oHeld = this._oUtilCompliance;
			return oHeld && oHeld.from === oPeriod.from && oHeld.to === oPeriod.to ? oHeld.rows : null;
		},

		_loadUtilCompliance: function () {
			var oViewModel = this.getModel("trView");
			var oPeriod = oViewModel.getProperty("/period");
			var sToday = iso(new Date());
			var sTo = oPeriod.to < sToday ? oPeriod.to : sToday;

			oViewModel.setProperty("/loading", true);
			TimesheetReportService.loadWeek(oPeriod.from, sTo).then(function (aRows) {
				this._oUtilCompliance = { from: oPeriod.from, to: oPeriod.to, rows: aRows };
				oViewModel.setProperty("/loading", false);
				this._renderUtil();
			}.bind(this)).catch(function (oError) {
				oViewModel.setProperty("/loading", false);
				this._showError("trErrorLoad", oError);
			}.bind(this));
		},

		/* =========================================================== */
		/* helpers                                                     */
		/* =========================================================== */

		getModel: function (sName) {
			return this.getView().getModel(sName);
		},

		setModel: function (oModel, sName) {
			this.getView().setModel(oModel, sName);
			return this;
		},

		getText: function (sKey, aArgs) {
			return this.getOwnerComponent().getModel("i18n").getResourceBundle().getText(sKey, aArgs);
		},

		/**
		 * @param {number} fPct how full a bar is, 0 to 100
		 * @returns {string} the bar's fill width as CSS, e.g. "42.5%"
		 */
		_width: function (fPct) {
			return Math.max(0, Math.min(100, fPct || 0)).toFixed(1) + "%";
		},

		/**
		 * @param {string} sPONo a purchase order number as held on the project
		 * @returns {string} as the design shows it, e.g. "PO 4500127"
		 */
		_poText: function (sPONo) {
			return /^PO\b/i.test(sPONo) ? sPONo : "PO " + sPONo;
		},

		/**
		 * Shows when the data was read next to the header's reload button. Kept per page
		 * by the shell, so it is still there when the user comes back.
		 * @param {string} sStamp e.g. "Last refreshed 09:41"
		 */
		_setStamp: function (sStamp) {
			var oAppModel = this.getOwnerComponent().getModel("app");
			// The whole object: a JSONModel does not create a missing parent on set.
			oAppModel.setProperty("/stamps", Object.assign({}, oAppModel.getProperty("/stamps"), { timesheetreport: sStamp }));
			// The design's Utilisation page has no stamp
			if (!this.getModel("trView").getProperty("/utilMode")) {
				oAppModel.setProperty("/page/stamp", sStamp);
			}
		},

		_remindSubject: function () {
			return this.getText("trRemindSubject", [this._weekText()]);
		},

		_weekText: function () {
			return this._oWeek ? this._rangeText(this._oWeek.from, this._oWeek.to) : "";
		},

		_monday: function (oDate) {
			var oCopy = new Date(oDate.getFullYear(), oDate.getMonth(), oDate.getDate());
			oCopy.setDate(oCopy.getDate() - ((oCopy.getDay() + 6) % 7));
			return oCopy;
		},

		/**
		 * @param {number} fValue a number of days
		 * @returns {string} to two decimal places, as the prototype shows days
		 */
		_num: function (fValue) {
			return Number(fValue || 0).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
		},

		/**
		 * @param {number} fValue an amount
		 * @param {string} [sCurrency] its currency, GBP when not given
		 * @returns {string} e.g. "£1,250"
		 */
		_money: function (fValue, sCurrency) {
			var sSymbol = (!sCurrency || sCurrency === "GBP") ? "£" : sCurrency + " ";
			return sSymbol + Number(fValue || 0).toLocaleString("en-GB", { maximumFractionDigits: 0 });
		},

		/**
		 * @param {number} iMinutes a duration
		 * @returns {string} as hh:mm
		 */
		_hours: function (iMinutes) {
			var iWhole = Math.round(iMinutes || 0);
			return String(Math.floor(iWhole / 60)).padStart(2, "0") + ":" + String(iWhole % 60).padStart(2, "0");
		},

		_clock: function (oDate) {
			return String(oDate.getHours()).padStart(2, "0") + ":" + String(oDate.getMinutes()).padStart(2, "0");
		},

		_dayText: function (sDay) {
			var oDay = parseDay(sDay);
			return oDay.getDate() + " " + MONTHS[oDay.getMonth()] + " " + oDay.getFullYear();
		},

		/**
		 * @param {string} sStart the first day, "yyyy-MM-dd"
		 * @param {string} sEnd the last day, "yyyy-MM-dd"
		 * @returns {string} e.g. "5 – 11 Oct 2026", "1 Apr – 8 Oct 2026"
		 */
		_rangeText: function (sStart, sEnd) {
			var oStart = parseDay(sStart);
			var oEnd = parseDay(sEnd);
			var sEndText = this._dayText(sEnd);

			if (sStart === sEnd) {
				return sEndText;
			}
			if (oStart.getFullYear() !== oEnd.getFullYear()) {
				return this._dayText(sStart) + " – " + sEndText;
			}
			if (oStart.getMonth() !== oEnd.getMonth()) {
				return oStart.getDate() + " " + MONTHS[oStart.getMonth()] + " – " + sEndText;
			}
			return oStart.getDate() + " – " + sEndText;
		},

		_showError: function (sTextKey, oError) {
			MessageBox.error(this.getText(sTextKey), {
				details: (oError && oError.message) || String(oError)
			});
		}
	});
});
