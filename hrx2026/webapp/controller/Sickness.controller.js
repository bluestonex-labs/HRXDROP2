sap.ui.define([
	"sap/ui/core/mvc/Controller",
	"sap/ui/core/Fragment",
	"sap/ui/model/json/JSONModel",
	"sap/ui/model/Filter",
	"sap/ui/model/FilterOperator",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"../model/Backend",
	"../model/CurrentUser",
	"../model/SicknessPolicy",
	"../model/SicknessService",
	"../model/formatter",
	"../model/Mail",
	"../model/Reminders"
], function (Controller, Fragment, JSONModel, Filter, FilterOperator, MessageBox, MessageToast, Backend, CurrentUser, SicknessPolicy, SicknessService, formatter, Mail, Reminders) {
	"use strict";

	var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

	var RESOURCE_FIELDS = ["EmpID", "FName", "LName", "Email", "IsActive", "ManagerID", "Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

	return Controller.extend("bsx.hrx.hrx2026.controller.Sickness", {

		formatter: formatter,

		/* =========================================================== */
		/* lifecycle                                                   */
		/* =========================================================== */

		onInit: function () {
			this.setModel(new JSONModel({
				busy: false,
				// The policy looks at the last 12 months, rolling from today
				year: SicknessPolicy.rollingYear(new Date()),
				ruleText: this.getText("skRule", [SicknessPolicy.TRIGGER_INSTANCES]),
				// state is the design's alert kind: "crit", "ok" or "info"
				alert: { text: "", state: "info" },
				// false until the HRX service can store trigger reviews and return to work
				reviewBound: SicknessService.isReviewBound(),
				allExpanded: false,
				allCount: ""
			}), "skView");

			this.setModel(new JSONModel({ employees: [], absences: [], triggers: [], rtw: [] }), "sk");

			// Which trigger histories are open, so a reload after an action does not
			// fold away what the admin was looking at.
			this._mExpanded = {};
			this._mPeopleExpanded = {};
			this._iLoad = 0;

			this.getOwnerComponent().getRouter().getRoute("sickness")
				.attachPatternMatched(this._onRouteMatched, this);
		},

		/**
		 * The view is reused across navigations, so every entry reloads. Nothing is
		 * fetched for somebody without manager rights - the page shows them the
		 * restricted notice instead.
		 */
		_onRouteMatched: function () {
			CurrentUser.ready(this.getOwnerComponent()).then(function (oProfile) {
				this._oProfile = oProfile;
				this._sOrgId = oProfile.orgId;

				if (oProfile.isManager) {
					this._load();
				}
			}.bind(this));
		},

		/* =========================================================== */
		/* data loading                                                */
		/* =========================================================== */

		/**
		 * Loads the last 12 months' absences, the trigger follow-ups logged in the
		 * financial years those months fall in, and every return to work still in progress.
		 * @returns {Promise} resolved once the page is filled in
		 */
		_load: function () {
			var oViewModel = this.getModel("skView");
			// Read again on every visit, so the 12 months move on with the date
			var oYear = SicknessPolicy.rollingYear(new Date());
			var iLoad = ++this._iLoad;

			oViewModel.setProperty("/year", oYear);
			oViewModel.setProperty("/busy", true);

			return Promise.all([
				this._loadEmployees(),
				SicknessService.getAbsences(this._sOrgId, oYear.from, oYear.to),
				// Follow-ups are kept by financial year; the 12 months overlap two
				Promise.all(oYear.startYears.map(function (iStartYear) {
					return SicknessService.getTriggerReviews(this._sOrgId, iStartYear);
				}, this)).then(function (aByYear) {
					return [].concat.apply([], aByYear);
				}),
				SicknessService.getReturnsToWork(this._sOrgId),
				SicknessService.getDaysOff(oYear.from, oYear.to)
			]).then(function (aResult) {
				// Reloading quickly can land answers out of order; only the latest
				// request may fill the page.
				if (iLoad !== this._iLoad) {
					return;
				}
				this._build(aResult[1], aResult[2], aResult[3], aResult[4]);
			}.bind(this)).catch(function (oError) {
				if (iLoad === this._iLoad) {
					this._build([], [], []);
					this._showError("skErrorLoad", oError);
				}
			}.bind(this)).then(function () {
				if (iLoad === this._iLoad) {
					oViewModel.setProperty("/busy", false);
				}
			}.bind(this));
		},

		/**
		 * The organisation's people, for the employee picker and to fill in names and
		 * emails the sickness service leaves out. Loaded once: it does not change while
		 * the page is open. A failure is reported, but does not stop the rest of the
		 * page loading.
		 * @returns {Promise} resolved once the people are in the model
		 */
		_loadEmployees: function () {
			if (this._pEmployees) {
				return this._pEmployees;
			}

			this._pEmployees = Backend.read(this.getOwnerComponent().getModel(), "/Resources", {
				urlParameters: { "$select": RESOURCE_FIELDS.join(",") },
				filters: [new Filter("OrgID", FilterOperator.EQ, this._sOrgId)]
			}).then(function (oData) {
				var aPeople = ((oData && oData.results) || []).map(function (oResource) {
					delete oResource.__metadata;
					oResource.FullName = ((oResource.FName || "") + " " + (oResource.LName || "")).trim();
					return oResource;
				}).sort(function (a, b) {
					return a.FullName.localeCompare(b.FullName);
				});

				this._mPeople = {};
				aPeople.forEach(function (oPerson) {
					this._mPeople[oPerson.EmpID] = oPerson;
				}, this);

				// Sickness is recorded by the person's own manager, or by an HR admin for anyone
				this.getModel("sk").setProperty("/employees", aPeople.filter(function (oPerson) {
					return oPerson.IsActive === "Y" && this._canActFor(oPerson.EmpID);
				}, this));
			}.bind(this)).catch(function (oError) {
				// Let the next visit try again.
				this._pEmployees = null;
				this._mPeople = this._mPeople || {};
				this._showError("skErrorEmployees", oError);
			}.bind(this));

			return this._pEmployees;
		},

		/**
		 * Shapes the service's answers into what the page binds against.
		 * @param {Array<object>} aRawAbsences absences from the service
		 * @param {Array<object>} aReviews trigger reviews from the service
		 * @param {Array<object>} aRawRtw returns to work from the service
		 * @param {object} [mDaysOff] by EmpID, each person's bank holidays and booked leave
		 */
		_build: function (aRawAbsences, aReviews, aRawRtw, mDaysOff) {
			var oViewModel = this.getModel("skView");
			var oModel = this.getModel("sk");
			var oYear = oViewModel.getProperty("/year");

			(oModel.getProperty("/triggers") || []).forEach(function (oTrigger) {
				this._mExpanded[oTrigger.EmpID] = !!oTrigger.expanded;
			}, this);

			// Sickness is private: only your own direct reports', unless you see everyone's
			var bSeesAll = !!this._oProfile.seesWholeTeam;
			var aAbsences = (aRawAbsences || []).map(this._toAbsence, this).filter(function (oAbsence) {
				return SicknessPolicy.inFiscalYear(oAbsence.StartDate, oYear) && (bSeesAll || oAbsence.canAct);
			}).sort(function (a, b) {
				return b.StartDate.localeCompare(a.StartDate);
			});

			var aAllTriggers = SicknessPolicy.triggers(aAbsences, oYear, aReviews, mDaysOff).map(this._toTrigger, this);
			var aRtw = (aRawRtw || []).map(this._toRtw, this).filter(function (oRtw) {
				return bSeesAll || oRtw.canAct;
			});

			this._setAbsenceStatus(aAbsences, aRtw);

			// Only open triggers stay in the list. A dismissed one moves to the All
			// sickness table, where the absences it covered carry the dismissal and
			// its reason - and a further absence brings it back as open.
			var aTriggers = aAllTriggers.filter(function (oTrigger) {
				return oTrigger.status === "OPEN";
			});
			var iOpen = aTriggers.length;
			var iDismissed = aAllTriggers.length - iOpen;

			aAllTriggers.forEach(function (oTrigger) {
				if (oTrigger.status !== "DISMISSED") {
					return;
				}
				oTrigger.absences.forEach(function (oAbsence, iIndex) {
					oAbsence.dismissed = true;
					oAbsence.dismissedTooltip = oTrigger.noteText;
					// The reason is written out once, on the newest absence it covered.
					oAbsence.dismissedNote = iIndex === 0 ? oTrigger.noteText : this.getText("skTriggerDismissed");
				}, this);
			}, this);

			oModel.setProperty("/absences", aAbsences);
			oModel.setProperty("/triggers", aTriggers);
			oViewModel.setProperty("/noTriggersText", this.getText(iDismissed ? "skNoOpenTriggers" : "skNoTriggers"));
			oModel.setProperty("/rtw", aRtw);

			// All sickness: one row per employee, most instances first (then most days
			// off, then name), opening on their instances and each absence in them.
			var mByEmp = {};
			aAbsences.forEach(function (oAbsence) {
				(mByEmp[oAbsence.EmpID] = mByEmp[oAbsence.EmpID] || []).push(oAbsence);
			});
			var aPeople = Object.keys(mByEmp).map(function (sEmpId) {
				var aOwn = mByEmp[sEmpId];
				var aGroups = SicknessPolicy.instanceGroups(aOwn, (mDaysOff || {})[sEmpId]);
				var fDays = aOwn.reduce(function (fTotal, oAbsence) {
					return fTotal + oAbsence.Days;
				}, 0);
				var oDismissed = aOwn.filter(function (oAbsence) {
					return oAbsence.dismissed;
				})[0];
				return {
					EmpID: sEmpId,
					Name: aOwn[0].Name,
					initials: aOwn[0].initials,
					instances: aGroups.length,
					days: fDays,
					summary: this.getText(aGroups.length === 1 ? "skOneInstance" : "skInstances", [aGroups.length]) +
						" · " + this._daysText(fDays),
					dismissedNote: oDismissed ? oDismissed.dismissedTooltip : "",
					expanded: !!this._mPeopleExpanded[sEmpId],
					// newest instance first, as the absences are listed
					instanceList: aGroups.map(function (aGroup, iIndex) {
						var fGroupDays = aGroup.reduce(function (fTotal, oAbsence) {
							return fTotal + oAbsence.Days;
						}, 0);
						return {
							title: this.getText("skInstanceTitle", [iIndex + 1,
								this._rangeText(aGroup[0].StartDate, aGroup[aGroup.length - 1].EndDate),
								this._daysText(fGroupDays)]),
							absences: aGroup.slice().reverse()
						};
					}, this).reverse()
				};
			}, this).sort(function (a, b) {
				return (b.instances - a.instances) || (b.days - a.days) || a.Name.localeCompare(b.Name);
			});
			oModel.setProperty("/people", aPeople);

			oViewModel.setProperty("/allCount", this.getText(aPeople.length === 1 ? "skOnePerson" : "skPeople", [aPeople.length]));

			if (!SicknessService.isBound()) {
				oViewModel.setProperty("/alert", { text: this.getText("skNotBoundStrip"), state: "info" });
			} else if (iOpen) {
				oViewModel.setProperty("/alert", {
					text: this.getText(iOpen === 1 ? "skTriggerCount" : "skTriggerCountPlural", [iOpen]),
					state: "crit"
				});
			} else {
				oViewModel.setProperty("/alert", { text: this.getText(iDismissed ? "skNoOpenTriggersAlert" : "skNoTriggersAlert"), state: "ok" });
			}
		},

		/**
		 * The All sickness table's Status column. An absence is Open while the return
		 * to work it started is still in progress - that is, its employee has one open
		 * that was opened when (or before) the absence was recorded. Every other
		 * absence has been actioned.
		 * @param {Array<object>} aAbsences the absences, as _toAbsence shapes them
		 * @param {Array<object>} aRtw the returns to work in progress, as _toRtw shapes them
		 */
		_setAbsenceStatus: function (aAbsences, aRtw) {
			var mOpenedOn = {};
			aRtw.forEach(function (oRtw) {
				mOpenedOn[oRtw.EmpID] = oRtw.OpenedOn || "";
			});

			aAbsences.forEach(function (oAbsence) {
				var bHasRtw = Object.prototype.hasOwnProperty.call(mOpenedOn, oAbsence.EmpID);
				var bOpen = bHasRtw && this._isCoveredBy(oAbsence, mOpenedOn[oAbsence.EmpID]);

				oAbsence.statusText = this.getText(bOpen ? "skStatusOpen" : "skStatusActioned");
				oAbsence.statusKind = bOpen ? "warn" : "ok";
			}, this);
		},

		/**
		 * Whether an absence is part of a return to work opened at a time: the process is
		 * opened just after the absence is saved, so allow a minute either way; an
		 * absence recorded later carries the same process on.
		 * @param {object} oAbsence the absence, as _toAbsence shapes it
		 * @param {string} sOpenedOn when the return to work was opened
		 * @returns {boolean} true when it is
		 */
		_isCoveredBy: function (oAbsence, sOpenedOn) {
			return !oAbsence.RecordedOn || !sOpenedOn ||
				new Date(oAbsence.RecordedOn).getTime() >= new Date(sOpenedOn).getTime() - 60000;
		},

		/**
		 * The return to work in progress that only this absence is part of - deleted
		 * with it. One that a later absence carried on is still needed, so is kept.
		 * @param {object} oAbsence the absence, as _toAbsence shapes it
		 * @returns {object|null} the return to work, as _toRtw shapes it
		 */
		_rtwOnlyFor: function (oAbsence) {
			var oRtw = (this.getModel("sk").getProperty("/rtw") || []).filter(function (o) {
				return o.EmpID === oAbsence.EmpID;
			})[0];
			if (!oRtw || !this._isCoveredBy(oAbsence, oRtw.OpenedOn)) {
				return null;
			}
			var bShared = (this.getModel("sk").getProperty("/absences") || []).some(function (o) {
				return o.AbsenceID !== oAbsence.AbsenceID && o.EmpID === oAbsence.EmpID && this._isCoveredBy(o, oRtw.OpenedOn);
			}, this);
			return bShared ? null : oRtw;
		},

		_toAbsence: function (oRaw) {
			var oPerson = this._person(oRaw.EmpID);
			var sName = oRaw.Name || (oPerson && oPerson.FullName) || oRaw.EmpID || "";
			var sStart = Backend.dayKey(oRaw.StartDate);
			var sEnd = Backend.dayKey(oRaw.EndDate) || sStart;
			var fDays = parseFloat(oRaw.Days) || 0;

			return {
				AbsenceID: oRaw.AbsenceID,
				EmpID: oRaw.EmpID,
				Name: sName,
				Email: oRaw.Email || (oPerson && oPerson.Email) || "",
				initials: formatter.nameInitials(sName),
				StartDate: sStart,
				EndDate: sEnd,
				// which half of the first and last day: a sickness that starts after a
				// morning worked, or ends before an afternoon worked, is a new instance
				StartHalf: oRaw.StartHalf || "AM",
				EndHalf: oRaw.EndHalf || "PM",
				Days: fDays,
				Reason: oRaw.Reason || "",
				Notes: oRaw.Notes || "",
				FitNote: oRaw.FitNote === "Y" || oRaw.FitNote === true,
				RecordedOn: oRaw.RecordedOn || "",
				recordedText: Backend.dayKey(oRaw.RecordedOn) ? this._rangeText(Backend.dayKey(oRaw.RecordedOn), Backend.dayKey(oRaw.RecordedOn)) : "",
				statusText: "",
				statusKind: "ok",
				dateText: this._rangeText(sStart, sEnd),
				durationText: this._daysText(fDays),
				dismissed: false,
				dismissedTooltip: "",
				dismissedNote: "",
				canAct: this._canActFor(oRaw.EmpID)
			};
		},

		_toTrigger: function (oTrigger) {
			var oPerson = this._person(oTrigger.EmpID);
			var sName = oTrigger.Name || (oPerson && oPerson.FullName) || oTrigger.EmpID;
			var sEmail = (oPerson && oPerson.Email) || oTrigger.absences.reduce(function (sFound, oAbsence) {
				return sFound || oAbsence.Email;
			}, "");
			var bDismissed = oTrigger.status === "DISMISSED";
			var sEmailedOn = Backend.dayKey(oTrigger.emailedOn);

			return Object.assign({}, oTrigger, {
				Name: sName,
				Email: sEmail,
				firstName: sName.split(/\s+/)[0],
				initials: formatter.nameInitials(sName),
				summary: this.getText("skSummary", [oTrigger.instances, oTrigger.days.toFixed(1)]),
				// The head's pill: Open, or that a follow-up has gone (it stays open)
				pillText: this.getText(oTrigger.emailed ? "skEmailSent" : "skTriggerOpen"),
				pillKind: oTrigger.emailed ? "info" : "crit",
				historyCount: this.getText(oTrigger.instances === 1 ? "skAbsence" : "skAbsences", [oTrigger.instances]),
				dismissText: this.getText("skDismissButton"),
				noteText: bDismissed ? this.getText("skDismissedNote", [oTrigger.note]) : "",
				emailedText: sEmailedOn ?
					this.getText("skEmailedOn", [this._rangeText(sEmailedOn, sEmailedOn)]) : this.getText("skEmailed"),
				expanded: !!this._mExpanded[oTrigger.EmpID],
				canAct: this._canActFor(oTrigger.EmpID)
			});
		},

		_toRtw: function (oRaw) {
			var oPerson = this._person(oRaw.EmpID);
			var sName = oRaw.Name || (oPerson && oPerson.FullName) || oRaw.EmpID || "";
			var bCanAct = this._canActFor(oRaw.EmpID);

			return {
				RtwID: oRaw.RtwID,
				EmpID: oRaw.EmpID,
				Name: sName,
				Title: oRaw.Title || "",
				Email: oRaw.Email || (oPerson && oPerson.Email) || "",
				OpenedOn: oRaw.OpenedOn || "",
				initials: formatter.nameInitials(sName),
				canAct: bCanAct,
				steps: (oRaw.Steps || []).slice().sort(function (a, b) {
					return (a.StepNo || 0) - (b.StepNo || 0);
				}).map(function (oStep) {
					return {
						RtwID: oRaw.RtwID,
						StepNo: oStep.StepNo,
						Text: oStep.Text || "",
						done: oStep.Done === "Y" || oStep.Done === true,
						canAct: bCanAct
					};
				})
			};
		},

		/* =========================================================== */
		/* events: page                                                */
		/* =========================================================== */

		/**
		 * The shell's top-bar action on this page: "Record sickness".
		 */
		onPageAction: function () {
			if (this._oProfile && this._oProfile.isManager) {
				this.onOpenRecord();
			}
		},

		/**
		 * Opens or folds one trigger's absence history.
		 * @param {sap.ui.base.Event} oEvent the toggle's press event
		 */
		onToggleHistory: function (oEvent) {
			var oContext = oEvent.getSource().getBindingContext("sk");
			var bExpanded = !oContext.getProperty("expanded");

			this.getModel("sk").setProperty("expanded", bExpanded, oContext);
			this._mExpanded[oContext.getProperty("EmpID")] = bExpanded;
		},

		/**
		 * Filters All sickness to the employees whose name contains what was typed.
		 * @param {sap.ui.base.Event} oEvent the search field's liveChange or search event
		 */
		onSearchAll: function (oEvent) {
			var sQuery = (oEvent.getParameter("newValue") || oEvent.getParameter("query") || "").trim();
			this.byId("sicknessPeople").getBinding("items").filter(sQuery ? [new Filter("Name", FilterOperator.Contains, sQuery)] : []);
		},

		/**
		 * Opens or folds one employee in All sickness, on their instances and absences.
		 * @param {sap.ui.base.Event} oEvent the employee row's press event
		 */
		onTogglePerson: function (oEvent) {
			var oContext = oEvent.getSource().getBindingContext("sk");
			var bExpanded = !oContext.getProperty("expanded");

			this.getModel("sk").setProperty("expanded", bExpanded, oContext);
			this._mPeopleExpanded[oContext.getProperty("EmpID")] = bExpanded;
		},

		/**
		 * Opens or folds the All sickness card.
		 */
		onToggleAll: function () {
			var oViewModel = this.getModel("skView");
			oViewModel.setProperty("/allExpanded", !oViewModel.getProperty("/allExpanded"));
		},

		onRefresh: function () {
			if (this._oProfile && this._oProfile.isManager) {
				this._load();
			}
		},

		/* =========================================================== */
		/* events: record sickness                                     */
		/* =========================================================== */

		onOpenRecord: function () {
			this.setModel(new JSONModel({
				// "new", or "edit" when correcting a recorded absence (AbsenceID)
				mode: "new",
				AbsenceID: "",
				EmpID: "",
				Reason: "",
				Notes: "",
				FitNote: false,
				// Ticked when no fit note is needed (up to 7 days, self-certified)
				NoFitNote: false,
				// From day 8 a fit note is needed, so "No fit note needed" cannot be ticked
				fitNoteDue: false,
				// "Full Day", or "AM" / "PM" when one day is picked
				DayTime: "Full Day",
				singleDay: false,
				Days: 0,
				datesPicked: false,
				daysText: this.getText("skPickDates"),
				canSave: false,
				saving: false
			}), "skForm");

			this._loadEmployees();
			this._dialog("_pRecordDialog", "RecordSicknessDialog").then(function (oDialog) {
				this.byId("skDates").setValue("");
				this.byId("skEmployee").setValueState("None");
				oDialog.open();
			}.bind(this));
		},

		/**
		 * Opens the record dialog on a recorded absence, to correct it.
		 * @param {sap.ui.base.Event} oEvent the Edit button's press event
		 */
		onEditAbsence: function (oEvent) {
			var oAbsence = oEvent.getSource().getBindingContext("sk").getObject();

			this.setModel(new JSONModel({
				mode: "edit",
				AbsenceID: oAbsence.AbsenceID,
				EmpID: oAbsence.EmpID,
				Reason: oAbsence.Reason,
				Notes: oAbsence.Notes,
				FitNote: false,
				NoFitNote: false,
				fitNoteDue: false,
				DayTime: "Full Day",
				singleDay: false,
				Days: oAbsence.Days,
				datesPicked: true,
				daysText: "",
				canSave: false,
				saving: false
			}), "skForm");

			Promise.all([
				this._loadEmployees(),
				this._dialog("_pRecordDialog", "RecordSicknessDialog")
			]).then(function (aResults) {
				var oDates = this.byId("skDates");
				oDates.setDateValue(SicknessPolicy.parseDay(oAbsence.StartDate));
				oDates.setSecondDateValue(SicknessPolicy.parseDay(oAbsence.EndDate));
				this.onRecordInput();
				aResults[1].open();
			}.bind(this));
		},

		/**
		 * Deletes a recorded absence, every day of it, once the admin confirms - and the
		 * return-to-work checklist it started, unless another absence carried that on.
		 * @param {sap.ui.base.Event} oEvent the Delete button's press event
		 */
		onDeleteAbsence: function (oEvent) {
			var oAbsence = oEvent.getSource().getBindingContext("sk").getObject();
			var oRtw = this._rtwOnlyFor(oAbsence);

			MessageBox.confirm(this.getText(oRtw ? "skDeleteConfirmRtw" : "skDeleteConfirm", [oAbsence.Name, oAbsence.dateText]), {
				title: this.getText("skDeleteTitle"),
				actions: [MessageBox.Action.DELETE, MessageBox.Action.CANCEL],
				emphasizedAction: MessageBox.Action.DELETE,
				onClose: function (sAction) {
					if (sAction !== MessageBox.Action.DELETE) {
						return;
					}
					this.getModel("skView").setProperty("/busy", true);
					SicknessService.deleteAbsence(oAbsence.AbsenceID, oRtw && oRtw.RtwID).then(function () {
						MessageToast.show(this.getText("skDeleted"));
						this._load();
					}.bind(this)).catch(function (oError) {
						this.getModel("skView").setProperty("/busy", false);
						this._showError("skErrorDelete", oError);
					}.bind(this));
				}.bind(this)
			});
		},

		/**
		 * Recounts the working days - against the chosen employee's own work pattern -
		 * and decides whether the absence can be recorded yet.
		 */
		onRecordInput: function () {
			var oForm = this.getModel("skForm");
			var oDates = this.byId("skDates");
			var oFrom = oDates.getDateValue();
			var oTo = oDates.getSecondDateValue() || oFrom;
			var oEmployee = this.byId("skEmployee");
			var sEmpId = oEmployee.getSelectedKey();

			// A name typed that matches nobody leaves no key behind - say so rather than
			// silently refusing to save.
			oEmployee.setValueState(oEmployee.getValue() && !sEmpId ? "Error" : "None");
			oEmployee.setValueStateText(this.getText("skEmployeeUnknown"));

			var iDays = oFrom ? SicknessPolicy.workingDays(oFrom, oTo, SicknessPolicy.workPattern(this._person(sEmpId))) : 0;
			// A morning or afternoon can only be one day
			var bSingleDay = !!oFrom && SicknessPolicy.isoDate(oFrom) === SicknessPolicy.isoDate(oTo);
			if (!bSingleDay) {
				oForm.setProperty("/DayTime", "Full Day");
			}
			var bHalf = iDays === 1 && oForm.getProperty("/DayTime") !== "Full Day";
			var sDaysText = !oFrom ? this.getText("skPickDates") :
				bHalf ? this.getText("skHalfDay") :
				iDays ? this.getText(iDays === 1 ? "skWorkingDay" : "skWorkingDays", [iDays]) : this.getText("skNoWorkingDays");

			// Day 8 onwards needs a fit note (policy, section 3): counted in calendar days
			var bFitNoteDue = !!oFrom && Math.round((oTo - oFrom) / 86400000) + 1 >= 8;
			if (bFitNoteDue) {
				oForm.setProperty("/NoFitNote", false);
			}
			oForm.setProperty("/fitNoteDue", bFitNoteDue);

			oForm.setProperty("/EmpID", sEmpId);
			oForm.setProperty("/singleDay", bSingleDay);
			oForm.setProperty("/Days", bHalf ? 0.5 : iDays);
			oForm.setProperty("/datesPicked", !!oFrom);
			oForm.setProperty("/daysText", sDaysText);
			oForm.setProperty("/canSave", !!sEmpId && iDays > 0 && !!String(this.byId("skReason").getValue()).trim());
		},

		/**
		 * Record (or Save changes): first checks whether any of the days are already
		 * recorded as sick, by anyone. If so, it lists them and asks before saving -
		 * a morning already recorded doesn't stop the afternoon being added.
		 */
		onSaveRecord: function () {
			var oForm = this.getModel("skForm");
			var oDates = this.byId("skDates");
			var oFrom = oDates.getDateValue();
			var oTo = oDates.getSecondDateValue() || oFrom;
			var sNew = oForm.getProperty("/DayTime");
			var sOwn = oForm.getProperty("/mode") === "edit" ? oForm.getProperty("/AbsenceID") : "";

			oForm.setProperty("/saving", true);
			SicknessService.getRecordedSickDays(oForm.getProperty("/EmpID"), SicknessPolicy.isoDate(oFrom), SicknessPolicy.isoDate(oTo)).then(function (aRecorded) {
				var aClashes = aRecorded.filter(function (oDay) {
					// The same half, or a full day on either side, is the same sickness again
					return oDay.AbsenceID !== sOwn &&
						(oDay.DayTime === "Full Day" || sNew === "Full Day" || oDay.DayTime === sNew);
				});
				if (!aClashes.length) {
					this._saveRecord();
					return;
				}
				var sLines = aClashes.map(function (oDay) {
					return this.getText("skAlreadyRecordedLine", [
						SicknessPolicy.parseDay(oDay.date).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" }),
						this.getText(oDay.DayTime === "AM" ? "skDurMorning" : oDay.DayTime === "PM" ? "skDurAfternoon" : "skDurFull").toLowerCase(),
						this._recordedByName(oDay.createdBy),
						oDay.createdAt ? this._rangeText(String(oDay.createdAt).slice(0, 10), String(oDay.createdAt).slice(0, 10)) : "?"
					]);
				}, this).join("\n");
				var sAnyway = this.getText("skRecordAnyway");
				MessageBox.warning(this.getText("skAlreadyRecorded", [sLines]), {
					title: this.getText("skAlreadyRecordedTitle"),
					actions: [sAnyway, MessageBox.Action.CANCEL],
					emphasizedAction: MessageBox.Action.CANCEL,
					onClose: function (sAction) {
						if (sAction === sAnyway) {
							this._saveRecord();
						} else {
							oForm.setProperty("/saving", false);
						}
					}.bind(this)
				});
			}.bind(this)).catch(function (oError) {
				oForm.setProperty("/saving", false);
				this._showError("skErrorRecord", oError);
			}.bind(this));
		},

		/**
		 * Who recorded a sick day, as a name: createdBy is an email or an employee ID.
		 * @param {string} sCreatedBy the row's createdBy
		 * @returns {string} their name, or what was stored when they aren't known
		 */
		_recordedByName: function (sCreatedBy) {
			var sKey = String(sCreatedBy || "").toLowerCase();
			var oPerson = Object.keys(this._mPeople || {}).map(function (sId) {
				return this._mPeople[sId];
			}, this).filter(function (oPeople) {
				return String(oPeople.EmpID || "").toLowerCase() === sKey || String(oPeople.Email || "").toLowerCase() === sKey;
			})[0];
			return (oPerson && oPerson.FullName) || sCreatedBy || "?";
		},

		/**
		 * Saves the record dialog: a new absence, or the changes to one.
		 */
		_saveRecord: function () {
			var oForm = this.getModel("skForm");
			var oDates = this.byId("skDates");
			var oFrom = oDates.getDateValue();
			var oTo = oDates.getSecondDateValue() || oFrom;
			var iDays = oForm.getProperty("/Days");

			if (oForm.getProperty("/mode") === "edit") {
				SicknessService.updateAbsence(oForm.getProperty("/AbsenceID"), {
					EmpID: oForm.getProperty("/EmpID"),
					StartDate: SicknessPolicy.isoDate(oFrom),
					EndDate: SicknessPolicy.isoDate(oTo),
					Days: iDays,
					Reason: oForm.getProperty("/Reason").trim(),
					Notes: oForm.getProperty("/Notes").trim()
				}).then(function () {
					this.byId("recordSicknessDialog").close();
					MessageToast.show(this.getText("skUpdated"));
					this._load();
				}.bind(this)).catch(function (oError) {
					oForm.setProperty("/saving", false);
					this._showError("skErrorUpdate", oError);
				}.bind(this));
				return;
			}

			SicknessService.recordAbsence({
				OrgID: this._sOrgId,
				EmpID: oForm.getProperty("/EmpID"),
				StartDate: SicknessPolicy.isoDate(oFrom),
				EndDate: SicknessPolicy.isoDate(oTo),
				Days: iDays,
				Reason: oForm.getProperty("/Reason").trim(),
				Notes: oForm.getProperty("/Notes").trim(),
				DayTime: oForm.getProperty("/DayTime"),
				FitNote: oForm.getProperty("/FitNote") ? "Y" : "N",
				RecordedBy: this._oProfile.email,
				RtwSteps: SicknessPolicy.rtwSteps(!!oForm.getProperty("/FitNote"), !!oForm.getProperty("/NoFitNote"))
			}).then(function () {
				this.byId("recordSicknessDialog").close();
				MessageToast.show(this.getText(iDays === 1 ? "skRecordedDay" : "skRecordedDays", [iDays]));
				this._load();
			}.bind(this)).catch(function (oError) {
				oForm.setProperty("/saving", false);
				this._showError("skErrorRecord", oError);
			}.bind(this));
		},

		/**
		 * "Fit note received" and "No fit note needed" cannot both be ticked: ticking
		 * one unticks the other.
		 * @param {sap.ui.base.Event} oEvent the CheckBox select event
		 */
		onFitNoteSelect: function (oEvent) {
			var oForm = this.getModel("skForm");
			if (oEvent.getParameter("selected")) {
				oForm.setProperty(oEvent.getSource().getId().endsWith("skNoFitNote") ? "/FitNote" : "/NoFitNote", false);
			}
		},

		onCancelRecord: function () {
			this.byId("recordSicknessDialog").close();
		},

		onRecordAfterClose: function () {
			this.getModel("skForm").setProperty("/saving", false);
		},

		/* =========================================================== */
		/* events: policy triggers                                     */
		/* =========================================================== */

		/**
		 * Opens the follow-up message to the employee, written out ready to edit.
		 * @param {sap.ui.base.Event} oEvent the button press event
		 */
		onSendFollowUp: function (oEvent) {
			var oTrigger = oEvent.getSource().getBindingContext("sk").getObject();

			if (!oTrigger.Email) {
				MessageBox.error(this.getText("skNoEmail", [oTrigger.Name]));
				return;
			}

			this._oMessaging = oTrigger;
			this.setModel(new JSONModel({
				title: this.getText("skMessageTitle", [oTrigger.Name]),
				text: this.getText("skFollowUpBody", [oTrigger.firstName, oTrigger.instances]),
				canSave: true,
				saving: false
			}), "skMessage");

			this._dialog("_pMessageDialog", "SicknessMessageDialog").then(function (oDialog) {
				oDialog.open();
			});
		},

		onMessageInput: function (oEvent) {
			this.getModel("skMessage").setProperty("/canSave", !!String(oEvent.getParameter("value") || "").trim());
		},

		/**
		 * Sends the message - through the HRX service, or as a draft in the admin's own
		 * mail app where the service cannot send it - and logs it against the
		 * employee's attendance record. The trigger stays open - only a dismissal
		 * closes it - but is marked as emailed.
		 */
		onConfirmMessage: function () {
			var oMessage = this.getModel("skMessage");
			var oTrigger = this._oMessaging;
			var sSubject = this.getText("skFollowUpSubject");
			var sBody = oMessage.getProperty("/text").trim();
			var sOutcome;

			oMessage.setProperty("/saving", true);

			Reminders.send({
				kind: "Sickness",
				employeeIds: [oTrigger.EmpID],
				subject: sSubject,
				message: sBody,
				draft: { to: oTrigger.Email, subject: sSubject, body: sBody }
			}).then(function (oResult) {
				sOutcome = oResult.outcome;
				return this._review(oTrigger, "EMAILED", sBody);
			}.bind(this)).then(function () {
				this.byId("sicknessMessageDialog").close();
				MessageToast.show(this.getText(sOutcome === "sent" ? "skFollowUpLogged" : "skFollowUpDrafted"));
			}.bind(this)).catch(function (oError) {
				oMessage.setProperty("/saving", false);
				this._showError("skErrorFollowUp", oError);
			}.bind(this));
		},

		onCancelMessage: function () {
			this.byId("sicknessMessageDialog").close();
		},

		onMessageAfterClose: function () {
			this._oMessaging = null;
		},

		onOpenDismiss: function (oEvent) {
			this._oDismissing = oEvent.getSource().getBindingContext("sk").getObject();
			this.setModel(new JSONModel({ Note: "", canSave: false, saving: false }), "skDismiss");

			this._dialog("_pDismissDialog", "DismissTriggerDialog").then(function (oDialog) {
				oDialog.open();
			});
		},

		onDismissInput: function (oEvent) {
			this.getModel("skDismiss").setProperty("/canSave", !!String(oEvent.getParameter("value") || "").trim());
		},

		onConfirmDismiss: function () {
			var oDismiss = this.getModel("skDismiss");
			var oTrigger = this._oDismissing;

			oDismiss.setProperty("/saving", true);

			this._review(oTrigger, "DISMISSED", oDismiss.getProperty("/Note").trim()).then(function () {
				this.byId("dismissTriggerDialog").close();
				MessageToast.show(this.getText("skDismissed", [oTrigger.firstName]));
			}.bind(this)).catch(function (oError) {
				oDismiss.setProperty("/saving", false);
				this._showError("skErrorDismiss", oError);
			}.bind(this));
		},

		onCancelDismiss: function () {
			this.byId("dismissTriggerDialog").close();
		},

		onDismissAfterClose: function () {
			this._oDismissing = null;
		},

		/**
		 * Logs an action on a trigger and reloads the page to show it.
		 * @param {object} oTrigger the trigger
		 * @param {string} sStatus "EMAILED" or "DISMISSED"
		 * @param {string} sNote the follow-up sent, or the reason for dismissing
		 * @returns {Promise} resolved once the review is logged
		 */
		_review: function (oTrigger, sStatus, sNote) {
			return SicknessService.reviewTrigger({
				OrgID: this._sOrgId,
				EmpID: oTrigger.EmpID,
				// Kept against the financial year it was logged in
				FiscalYear: SicknessPolicy.fiscalYearOf(new Date()).startYear,
				Status: sStatus,
				Note: sNote,
				InstanceCount: oTrigger.instances,
				ReviewedBy: this._oProfile.email
			}).then(function () {
				this._load();
			}.bind(this));
		},

		/* =========================================================== */
		/* events: return to work                                      */
		/* =========================================================== */

		onMarkStepDone: function (oEvent) {
			var oStep = oEvent.getSource().getBindingContext("sk").getObject();

			SicknessService.completeRtwStep(oStep.RtwID, oStep.StepNo, this._oProfile.email).then(function () {
				MessageToast.show(this.getText("skStepDone"));
				this._load();
			}.bind(this)).catch(function (oError) {
				this._showError("skErrorStep", oError);
			}.bind(this));
		},

		onEmailRtw: function (oEvent) {
			var oRtw = oEvent.getSource().getBindingContext("sk").getObject();
			Mail.open({ to: oRtw.Email, subject: this.getText("skRtwSubject") });
		},

		onCompleteRtw: function (oEvent) {
			var oRtw = oEvent.getSource().getBindingContext("sk").getObject();
			var iOutstanding = oRtw.steps.filter(function (oStep) {
				return !oStep.done;
			}).length;

			if (iOutstanding) {
				MessageToast.show(this.getText(iOutstanding === 1 ? "skStepOutstanding" : "skStepsOutstanding", [iOutstanding]));
				return;
			}

			SicknessService.completeRtw(oRtw.RtwID, this._oProfile.email).then(function () {
				MessageToast.show(this.getText("skRtwCompleted", [oRtw.Name]));
				this._load();
			}.bind(this)).catch(function (oError) {
				this._showError("skErrorRtw", oError);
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

		getResourceBundle: function () {
			return this.getOwnerComponent().getModel("i18n").getResourceBundle();
		},

		getText: function (sKey, aArgs) {
			return this.getResourceBundle().getText(sKey, aArgs);
		},

		_person: function (sEmpId) {
			return (sEmpId && this._mPeople && this._mPeople[sEmpId]) || null;
		},

		/**
		 * A person's sickness is recorded, edited and acted on by their own manager, or by
		 * one of the HR admins (CurrentUser ADMINS) for anyone.
		 * @param {string} sEmpId an employee
		 * @returns {boolean} true when the signed-in user may act on their sickness
		 */
		_canActFor: function (sEmpId) {
			return !!(this._oProfile && this._oProfile.isAdmin) || this._isMyReport(sEmpId);
		},

		/**
		 * Whether the person reports directly to the signed-in user.
		 * @param {string} sEmpId an employee
		 * @returns {boolean} true when they report directly to the signed-in user
		 */
		_isMyReport: function (sEmpId) {
			var oPerson = this._person(sEmpId);
			var sMe = this._oProfile && this._oProfile.empID;
			return !!sMe && !!oPerson && oPerson.ManagerID === sMe;
		},

		/**
		 * Loads a dialog fragment once and keeps it for the life of the view.
		 * @param {string} sHandle the member that holds the loading promise
		 * @param {string} sName the fragment name
		 * @returns {Promise<sap.m.Dialog>} the dialog
		 */
		_dialog: function (sHandle, sName) {
			if (!this[sHandle]) {
				this[sHandle] = Fragment.load({
					id: this.getView().getId(),
					name: "bsx.hrx.hrx2026.fragment." + sName,
					controller: this
				}).then(function (oDialog) {
					this.getView().addDependent(oDialog);
					return oDialog;
				}.bind(this));
			}
			return this[sHandle];
		},

		/**
		 * @param {number} fDays a number of days
		 * @returns {string} e.g. "1 day", "3 days", "2.5 days"
		 */
		_daysText: function (fDays) {
			var sDays = Number.isInteger(fDays) ? String(fDays) : fDays.toFixed(1);
			return this.getText(fDays === 1 ? "skDay" : "skDays", [sDays]);
		},

		/**
		 * @param {string} sStart the first day, "yyyy-MM-dd"
		 * @param {string} sEnd the last day, "yyyy-MM-dd"
		 * @returns {string} as the design writes a range: "22 Jun 2026", or both days
		 * in full, "13 Jul 2026 – 14 Jul 2026"
		 */
		_rangeText: function (sStart, sEnd) {
			if (!sStart) {
				return "";
			}
			var fnDay = function (sDay) {
				var oDay = SicknessPolicy.parseDay(sDay);
				return oDay.getDate() + " " + MONTHS[oDay.getMonth()] + " " + oDay.getFullYear();
			};

			if (!sEnd || sStart === sEnd) {
				return fnDay(sStart);
			}
			return fnDay(sStart) + " – " + fnDay(sEnd);
		},

		/**
		 * Until the sickness service is bound every write fails the same way, and the
		 * admin needs to hear that rather than a generic error.
		 * @param {string} sTextKey the message for a real failure
		 * @param {Error} oError the failure
		 */
		_showError: function (sTextKey, oError) {
			if (oError && oError.notBound) {
				MessageBox.information(this.getText("skNotBound"));
				return;
			}
			MessageBox.error(this.getText(sTextKey), {
				details: (oError && oError.message) || String(oError)
			});
		}
	});
});
