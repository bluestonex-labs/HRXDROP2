sap.ui.define([
	"sap/ui/core/mvc/Controller",
	"sap/ui/core/Fragment",
	"sap/ui/core/format/DateFormat",
	"sap/ui/model/json/JSONModel",
	"sap/ui/model/Filter",
	"sap/ui/model/FilterOperator",
	"sap/m/MessageToast",
	"sap/m/MessageBox",
	"../model/Backend",
	"../model/Hrx",
	"../model/HrxServices",
	"../model/CurrentUser",
	"../model/formatter",
	"../model/BillingSchemes",
	"../model/RequiredFields",
	"../model/Toast"
], function (Controller, Fragment, DateFormat, JSONModel, Filter, FilterOperator, MessageToast, MessageBox, Backend, Hrx, HrxServices, CurrentUser, formatter,
	BillingSchemes, RequiredFields, Toast) {
	"use strict";

	// Root path of the backend services - see xs-app.json (deployed) and ui5.yaml (local).
	var SERVICE_ROOT = Backend.SERVICE_ROOT;

	var PROJECTS_SERVICE = SERVICE_ROOT + "/hrx/manageProjects.xsjs";
	var ASSIGNMENTS_SERVICE = SERVICE_ROOT + "/hrx/manageAssignments.xsjs";
	var ATTACHMENTS_SERVICE = SERVICE_ROOT + "/hrx/manageAttachments.xsjs";

	// The project manager filter's choice for projects that have none
	var NO_MANAGER = "-";

	// Only these people can be chosen as a project's manager (HR decision).
	var PROJECT_MANAGERS = [
		"tina.porter@bluestonex.com",
		"vicky.williams@bluestonex.com",
		"tia.menhennet@bluestonex.com"
	];


	// Dates as the design writes them, e.g. "1 Apr 2020".
	var DAY_FORMAT = DateFormat.getDateInstance({ pattern: "d MMM yyyy" });

	// The project list does not need the client logo, which is a base64 blob.
	var LIST_FIELDS = [
		"OrgID", "ProjectKey", "ProjectDesc", "ClientKey", "ProjectTypeKey", "StartDate",
		"EndDate", "PriorityKey", "PONumber", "POValue", "IsTimeBookingAllowed",
		"ProjectManagerID", "TotBillableDays", "ClientDesc", "ClientLocation"
	];

	return Controller.extend("bsx.hrx.hrx2026.controller.ManageProjects", {

		formatter: formatter,

		/* =========================================================== */
		/* lifecycle                                                   */
		/* =========================================================== */

		onInit: function () {
			this._sOrgId = this._resolveOrgId();

			this.setModel(new JSONModel({
				// "list" (nothing open), "open" (list + project) or "full" (project only)
				layout: "list",
				fullScreen: false,
				listBusy: true,
				detailBusy: false,
				tabBusy: false,
				saving: false,
				title: this.getText("mpListTitle"),
				searchQuery: "",
				// the Resourcing tab's search by resource name
				resourceSearch: "",
				// the Info tab's + for a new project area: the box is open, and what is typed in it
				addingArea: false,
				newAreaName: "",
				selectedId: null,
				selectedTab: "info",
				filter: this._defaultFilter(),
				filterDraft: this._defaultFilter()
			}), "mpView");

			this.setModel(new JSONModel({
				allProjects: [],
				projects: [],
				clients: [],
				// the filter's client choices: "All clients", then every client
				filterClients: [],
				projectTypes: [],
				priorities: [],
				managers: [],
				billing: [],
				tasks: [],
				// Whether the backend has project areas at all - see _loadLookups.
				tasksAvailable: true
			}), "mp");

			this.setModel(new JSONModel({}), "mpDetail");
			this.setModel(new JSONModel(this._emptyTabs()), "mpTabs");
			this.setModel(new JSONModel({}), "mpForm");
			this.setModel(new JSONModel({ title: "", text: "", action: "" }), "mpConfirm");

			this._pLookupsLoaded = this._loadLookups();

			this.getOwnerComponent().getRouter().getRoute("projects")
				.attachPatternMatched(this._onRouteMatched, this);
		},

		/**
		 * The view is reused across navigations, so entering the app always returns to
		 * the project list rather than to whatever was open before.
		 */
		_onRouteMatched: function () {
			var oViewModel = this.getModel("mpView");
			oViewModel.setProperty("/searchQuery", "");
			oViewModel.setProperty("/filter", this._defaultFilter());
			oViewModel.setProperty("/filterDraft", this._defaultFilter());
			this._closeDetail();
			this._pLookupsLoaded.then(this._loadProjects.bind(this));
		},

		/* =========================================================== */
		/* data loading                                                */
		/* =========================================================== */

		_loadLookups: function () {
			var oModel = this.getModel("mp");

			return Promise.all([
				this._read("/Clients", { filters: [new Filter("OrgID", FilterOperator.EQ, this._sOrgId)] }),
				this._read("/ProjectTypes", { filters: [new Filter("OrgID", FilterOperator.EQ, this._sOrgId)] }),
				this._read("/Priorities", { filters: [new Filter("OrgID", FilterOperator.EQ, this._sOrgId)] }),
				this._read("/Resources", {
					urlParameters: { "$select": "EmpID,FName,LName,IsActive,UserTypeKey,Email" },
					filters: [new Filter("OrgID", FilterOperator.EQ, this._sOrgId)]
				}),
				this._read("/PredefinedBilling", { filters: [new Filter("OrgID", FilterOperator.EQ, this._sOrgId)] }),
				// Optional: some systems' services have no project areas at all, and a
				// 404 on this one used to fail every value help on the page with it.
				this._readOptional("/Task")
			]).then(function (aResults) {
				oModel.setProperty("/tasksAvailable",
					Backend.hasEntitySet(this.getOwnerComponent().getModel(), "/Task"));

				var aClients = this._strip(aResults[0]).sort(function (a, b) {
					return (a.ClientDesc || "").localeCompare(b.ClientDesc || "");
				});
				this._mClientNames = aClients.reduce(function (mNames, oClient) {
					mNames[oClient.ClientKey] = oClient.ClientDesc;
					return mNames;
				}, {});

				var aResources = this._strip(aResults[3])
					.filter(function (oResource) {
						return oResource.IsActive === "Y";
					})
					.map(function (oResource) {
						oResource.FullName = ((oResource.FName || "") + " " + (oResource.LName || "")).trim();
						return oResource;
					})
					.sort(function (a, b) {
						return a.FullName.localeCompare(b.FullName);
					});
				this._mResourceNames = aResources.reduce(function (mNames, oResource) {
					mNames[oResource.EmpID] = oResource.FullName;
					return mNames;
				}, {});

				oModel.setProperty("/clients", aClients);
				oModel.setProperty("/filterClients", [{
					ClientKey: "",
					ClientDesc: this.getText("mpFilterAllClients")
				}].concat(aClients));
				oModel.setProperty("/projectTypes", this._strip(aResults[1]));
				oModel.setProperty("/priorities", this._strip(aResults[2]));
				oModel.setProperty("/managers", aResources);
				oModel.setProperty("/projectManagers", aResources.filter(function (oResource) {
					return PROJECT_MANAGERS.indexOf((oResource.Email || "").toLowerCase()) !== -1;
				}));
				oModel.setProperty("/billing", this._strip(aResults[4]));
				oModel.setProperty("/tasks", this._strip(aResults[5]).sort(function (a, b) {
					return (a.TaskDesc || "").localeCompare(b.TaskDesc || "");
				}));
			}.bind(this)).catch(function (oError) {
				this._showError("mpErrorLookups", oError);
			}.bind(this));
		},

		_loadProjects: function () {
			var oViewModel = this.getModel("mpView");
			oViewModel.setProperty("/listBusy", true);

			return this._read("/ProjectsData", {
				urlParameters: { "$select": LIST_FIELDS.join(",") },
				filters: [new Filter("OrgID", FilterOperator.EQ, this._sOrgId)]
			}).then(function (oData) {
				this.getModel("mp").setProperty("/allProjects", this._strip(oData));
				this._applyListFilters();
				oViewModel.setProperty("/listBusy", false);
			}.bind(this)).catch(function (oError) {
				oViewModel.setProperty("/listBusy", false);
				this._showError("mpErrorProjects", oError);
			}.bind(this));
		},

		_applyListFilters: function () {
			var oViewModel = this.getModel("mpView");
			var oFilter = oViewModel.getProperty("/filter");
			var sQuery = (oViewModel.getProperty("/searchQuery") || "").trim().toLowerCase();

			var aFiltered = (this.getModel("mp").getProperty("/allProjects") || []).filter(function (oProject) {
				if (oFilter.client && oProject.ClientKey !== oFilter.client) {
					return false;
				}
				if (oFilter.timeBooking !== "A" && (oProject.IsTimeBookingAllowed || "N") !== oFilter.timeBooking) {
					return false;
				}
				if (oFilter.manager && (oProject.ProjectManagerID || NO_MANAGER) !== oFilter.manager) {
					return false;
				}
				if (sQuery) {
					return [oProject.ProjectDesc, oProject.ProjectKey, oProject.ClientDesc, oProject.PONumber]
						.join(" ").toLowerCase().indexOf(sQuery) !== -1;
				}
				return true;
			}).sort(function (a, b) {
				var iByClient = (a.ClientDesc || "").localeCompare(b.ClientDesc || "");
				return iByClient !== 0 ? iByClient : (a.ProjectDesc || "").localeCompare(b.ProjectDesc || "");
			});

			this.getModel("mp").setProperty("/projects", aFiltered);
			oViewModel.setProperty("/title", this.getText("mpListTitleCount", [aFiltered.length]));
		},

		/**
		 * Opens a project in the detail column.
		 * @param {object} oKeys the ProjectKey/ClientKey pair identifying the project
		 * @returns {Promise} resolved once the project is shown
		 */
		_showProject: function (oKeys) {
			var oViewModel = this.getModel("mpView");

			oViewModel.setProperty("/selectedId", oKeys.ProjectKey);
			oViewModel.setProperty("/selectedClientKey", oKeys.ClientKey);
			oViewModel.setProperty("/selectedTab", "info");
			oViewModel.setProperty("/resourceSearch", "");
			oViewModel.setProperty("/addingArea", false);
			this.byId("projectAssignmentTable").getBinding("items").filter([]);
			oViewModel.setProperty("/layout", oViewModel.getProperty("/fullScreen") ? "full" : "open");
			oViewModel.setProperty("/detailBusy", true);
			this.getModel("mpTabs").setData(this._emptyTabs());

			return Promise.all([
				this._read(Backend.keyPath("ProjectsData", {
					OrgID: this._sOrgId,
					ProjectKey: oKeys.ProjectKey,
					ClientKey: oKeys.ClientKey
				})),
				this._readOptional("/Proj_Task_Assign_Text", {
					filters: [new Filter("ProjectKey", FilterOperator.EQ, oKeys.ProjectKey)]
				})
			]).then(function (aResults) {
				var oDetail = this._toDetail(aResults[0], this._strip(aResults[1]));
				// A project already managed by someone else keeps showing them until it is changed.
				var aChoices = (this.getModel("mp").getProperty("/projectManagers") || []).slice();
				var oCurrent = (this.getModel("mp").getProperty("/managers") || []).find(function (oResource) {
					return oResource.EmpID === oDetail.ProjectManagerID;
				});
				if (oCurrent && aChoices.indexOf(oCurrent) === -1) {
					aChoices.push(oCurrent);
				}
				oDetail.managerChoices = aChoices;
				this.getModel("mpDetail").setData(oDetail);
				oViewModel.setProperty("/detailBusy", false);
				this._loadClientComponents(oKeys.ClientKey);
			}.bind(this)).catch(function (oError) {
				oViewModel.setProperty("/detailBusy", false);
				this._closeDetail();
				this._showError("mpErrorProjectDetail", oError);
			}.bind(this));
		},

		_toDetail: function (oProject, aProjectTasks) {
			return {
				OrgID: oProject.OrgID || this._sOrgId,
				ProjectKey: oProject.ProjectKey,
				ProjectDesc: oProject.ProjectDesc || "",
				ClientKey: oProject.ClientKey,
				ClientDesc: oProject.ClientDesc || this._clientName(oProject.ClientKey),
				ClientLocation: oProject.ClientLocation || "",
				ProjectTypeKey: oProject.ProjectTypeKey || "",
				PriorityKey: oProject.PriorityKey || "",
				ProjectManagerID: oProject.ProjectManagerID || "",
				// One of the client's components (set up in Manage Clients), for SupportX
				ClientComponentID: oProject.ClientComponentID || "",
				components: [],
				PONumber: oProject.PONumber || "",
				POValue: oProject.POValue || "",
				TotBillableDays: oProject.TotBillableDays || "",
				StartDate: formatter.toDate(oProject.StartDate),
				EndDate: formatter.toDate(oProject.EndDate),
				IsTimeBookingAllowed: oProject.IsTimeBookingAllowed || "N",
				TimeBooking: oProject.IsTimeBookingAllowed === "Y",
				// The project areas double as the pool an assignment can draw from.
				taskKeys: aProjectTasks.map(function (oTask) {
					return oTask.TaskKey;
				}),
				projectTasks: aProjectTasks
			};
		},

		/**
		 * Fills the Component dropdown with the components set up for the project's
		 * client in Manage Clients. Only when the HRX service has the project component.
		 * @param {string} sClientKey the client's ID
		 */
		_loadClientComponents: function (sClientKey) {
			if (!sClientKey || !HrxServices.hasProperty("Projects", "ClientComponent_ID")) {
				return;
			}
			Hrx.list("ClientComponents", {
				$filter: "Client_ID eq " + sClientKey,
				$select: "ID,Software,Component,SubComponent"
			}).then(function (aComponents) {
				var aChoices = aComponents.map(function (oComponent) {
					return {
						ID: oComponent.ID,
						// e.g. "Maextro · Cloud · Sales orders"
						Text: [oComponent.Software, oComponent.Component, oComponent.SubComponent].filter(Boolean).join(" · ")
					};
				});
				this.getModel("mpDetail").setProperty("/components", aChoices);
			}.bind(this)).catch(function (oError) {
				this._showError("mpErrorComponents", oError);
			}.bind(this));
		},

		_clientName: function (sClientKey) {
			return (this._mClientNames && this._mClientNames[sClientKey]) || sClientKey || "";
		},

		_resourceName: function (sEmpId) {
			return (this._mResourceNames && this._mResourceNames[sEmpId]) || sEmpId || "";
		},

		/* =========================================================== */
		/* tabs                                                        */
		/* =========================================================== */

		onTabSelect: function (oEvent) {
			this._loadTab(oEvent.getParameter("key"));
		},

		_loadTab: function (sKey) {
			var oViewModel = this.getModel("mpView");
			var sProjectKey = oViewModel.getProperty("/selectedId");
			if (!sProjectKey) {
				return Promise.resolve();
			}

			switch (sKey) {
				case "resourcing":
					return this._loadAssignments(sProjectKey);
				case "attachments":
					return this._loadAttachments(sProjectKey);
				case "contacts":
					return this._loadClientTeam(sProjectKey, oViewModel.getProperty("/selectedClientKey"));
				default:
					return Promise.resolve();
			}
		},

		_loadAssignments: function (sProjectKey) {
			return this._withTabBusy(this._getJson(ASSIGNMENTS_SERVICE + "?cmd=fetch&" + new URLSearchParams({
				orgID: this._sOrgId,
				projectKey: sProjectKey
			}).toString()).then(function (oData) {
				this.getModel("mpTabs").setProperty("/assignments", (oData.assignments || []).map(function (oAssignment) {
					oAssignment.FullName = ((oAssignment.Fname || oAssignment.FName || "") + " " +
						(oAssignment.Lname || oAssignment.LName || "")).trim();
					// TaskAssigned arrives as a JSON string on some rows and an array on others.
					if (typeof oAssignment.TaskAssigned === "string") {
						try {
							oAssignment.TaskAssigned = JSON.parse(oAssignment.TaskAssigned);
						} catch (oParseError) {
							oAssignment.TaskAssigned = [];
						}
					}
					oAssignment.TaskAssigned = oAssignment.TaskAssigned || [];
					return oAssignment;
				}));
			}.bind(this)), "mpErrorAssignments");
		},

		_loadAttachments: function (sProjectKey) {
			return this._withTabBusy(this._getJson(ATTACHMENTS_SERVICE + "?cmd=fetch&" + new URLSearchParams({
				OrgID: this._sOrgId,
				ProjectKey: sProjectKey
			}).toString()).then(function (oData) {
				this.getModel("mpTabs").setProperty("/attachments", oData.attachments || []);
			}.bind(this)), "mpErrorAttachments");
		},

		_withTabBusy: function (pWork, sErrorKey) {
			var oViewModel = this.getModel("mpView");
			oViewModel.setProperty("/tabBusy", true);

			return pWork.then(function () {
				oViewModel.setProperty("/tabBusy", false);
			}).catch(function (oError) {
				oViewModel.setProperty("/tabBusy", false);
				this._showError(sErrorKey, oError);
			}.bind(this));
		},

		/* =========================================================== */
		/* list events                                                 */
		/* =========================================================== */

		onSearch: function () {
			this._applyListFilters();
		},

		/**
		 * Back to every project: the search cleared and the filter as the page opens.
		 */
		onResetFilters: function () {
			var oViewModel = this.getModel("mpView");
			oViewModel.setProperty("/searchQuery", "");
			oViewModel.setProperty("/filter", this._defaultFilter());
			oViewModel.setProperty("/filterDraft", this._defaultFilter());
			this._applyListFilters();
		},

		/**
		 * Reloads the projects, with the search and filter back as the page opens.
		 */
		onRefresh: function () {
			var oViewModel = this.getModel("mpView");
			var sProjectKey = oViewModel.getProperty("/selectedId");
			var sClientKey = oViewModel.getProperty("/selectedClientKey");

			this.onResetFilters();
			this._loadProjects().then(function () {
				if (sProjectKey) {
					this._showProject({ ProjectKey: sProjectKey, ClientKey: sClientKey });
				}
			}.bind(this));
		},

		onProjectSelect: function (oEvent) {
			var oItem = oEvent.getParameter("listItem");
			var oContext = oItem && oItem.getBindingContext("mp");
			if (oContext) {
				this._showProject(oContext.getObject());
			}
		},

		onCloseDetail: function () {
			this._closeDetail();
		},

		_closeDetail: function () {
			var oViewModel = this.getModel("mpView");
			oViewModel.setProperty("/layout", "list");
			oViewModel.setProperty("/fullScreen", false);
			oViewModel.setProperty("/selectedId", null);
			oViewModel.setProperty("/selectedClientKey", null);
			oViewModel.setProperty("/selectedTab", "info");
			this.getModel("mpDetail").setData({});
			this.getModel("mpTabs").setData(this._emptyTabs());
		},

		onToggleFullScreen: function () {
			var oViewModel = this.getModel("mpView");
			var bFullScreen = !oViewModel.getProperty("/fullScreen");
			oViewModel.setProperty("/fullScreen", bFullScreen);
			oViewModel.setProperty("/layout", bFullScreen ? "full" : "open");
		},

		/* =========================================================== */
		/* list filter                                                 */
		/* =========================================================== */

		onOpenFilter: function () {
			var oViewModel = this.getModel("mpView");
			oViewModel.setProperty("/filterDraft", Object.assign({}, oViewModel.getProperty("/filter")));
			this.getModel("mp").setProperty("/filterManagers", this._filterManagers());
			this._openDialog("_pFilterDialog", "bsx.hrx.hrx2026.fragment.ProjectFilterDialog");
		},

		/**
		 * The filter's project manager choices: "All project managers", everyone who
		 * manages a project now (A to Z), then "No project manager". Worked out each
		 * time the filter opens, so a manager changed on a project is offered at once.
		 * @returns {Array<object>} { key, text }
		 */
		_filterManagers: function () {
			var mNames = this._mResourceNames || {};
			var aManagers = [];
			(this.getModel("mp").getProperty("/allProjects") || []).forEach(function (oProject) {
				var sManager = oProject.ProjectManagerID;
				if (sManager && !aManagers.some(function (oManager) {
					return oManager.key === sManager;
				})) {
					aManagers.push({ key: sManager, text: mNames[sManager] || sManager });
				}
			});
			aManagers.sort(function (a, b) {
				return a.text.localeCompare(b.text);
			});
			return [{ key: "", text: this.getText("mpFilterAllManagers") }]
				.concat(aManagers)
				.concat([{ key: NO_MANAGER, text: this.getText("mpFilterNoManager") }]);
		},

		onConfirmFilter: function () {
			var oViewModel = this.getModel("mpView");
			oViewModel.setProperty("/filter", Object.assign({}, oViewModel.getProperty("/filterDraft")));
			this._applyListFilters();
			this._closeDialog("_pFilterDialog");
		},

		onCancelFilter: function () {
			this._closeDialog("_pFilterDialog");
		},

		/* =========================================================== */
		/* project info                                                */
		/* =========================================================== */

		/**
		 * Saves the project header, including the project areas it is broken down into.
		 */
		onSaveProject: function () {
			var oDetail = this.getModel("mpDetail").getData();

			if (!oDetail.ProjectKey) {
				return;
			}
			if (!this._validateRequired([{ id: "projectDesc", value: oDetail.ProjectDesc }])) {
				return;
			}

			this._save(PROJECTS_SERVICE + "?cmd=update", {
				ProjectKey: oDetail.ProjectKey,
				ProjectDesc: oDetail.ProjectDesc,
				ProjectTypeKey: oDetail.ProjectTypeKey || "",
				StartDate: this._isoDate(oDetail.StartDate),
				EndDate: this._isoDate(oDetail.EndDate),
				PriorityKey: oDetail.PriorityKey || "",
				PONumber: oDetail.PONumber || "",
				POValue: String(oDetail.POValue || "0"),
				IsTimeBookingAllowed: oDetail.TimeBooking ? "Y" : "N",
				ProjectManagerID: oDetail.ProjectManagerID || "",
				ClientComponentID: oDetail.ClientComponentID || "",
				TotBillableDays: String(oDetail.TotBillableDays || "0"),
				ProjectTask: (oDetail.taskKeys || []).map(function (sTaskKey) {
					return { TaskKey: sTaskKey };
				})
			}, "mpSaved", "mpErrorSave").then(function () {
				return this._loadProjects().then(function () {
					return this._showProject({ ProjectKey: oDetail.ProjectKey, ClientKey: oDetail.ClientKey });
				}.bind(this));
			}.bind(this)).catch(function () { /* reported by _save */ });
		},

		/* =========================================================== */
		/* create project                                              */
		/* =========================================================== */

		onOpenAddProject: function () {
			// The design asks only for the name, client, type, manager and priority. A new
			// project starts today, is open-ended and open for booking; the rest is set on
			// its Info tab, which opens as soon as it is created.
			this.getModel("mpForm").setData({
				ProjectDesc: "",
				ClientKey: "",
				ProjectTypeKey: "",
				PriorityKey: "",
				ProjectManagerID: "",
				PONumber: "",
				POValue: "",
				TotBillableDays: "",
				StartDate: new Date(),
				EndDate: null,
				TimeBooking: true,
				taskKeys: []
			});
			if (this.byId("newProjectBillableDays")) {
				this.byId("newProjectBillableDays").setValueState("None");
			}
			this._openDialog("_pAddProjectDialog", "bsx.hrx.hrx2026.fragment.AddProjectDialog");
		},

		onCancelAddProject: function () {
			this._closeDialog("_pAddProjectDialog");
		},

		onCreateProject: function () {
			var oForm = this.getModel("mpForm").getData();

			// Every missing field is marked at once, not one per press of Create.
			var bDesc = this._validateRequired([{ id: "newProjectDesc", value: oForm.ProjectDesc }], true);
			var bPicked = this._validateSelection([
				{ id: "newProjectClient", value: oForm.ClientKey },
				{ id: "newProjectType", value: oForm.ProjectTypeKey }
			], true);
			if (!bDesc || !bPicked) {
				Toast.error(this.getText("mpMandatory"));
				return;
			}

			// Billable days can be left empty (saved as 0), but never below 0.
			var oDaysInput = this.byId("newProjectBillableDays");
			var bDaysOk = !(parseFloat(oForm.TotBillableDays) < 0);
			oDaysInput.setValueState(bDaysOk ? "None" : "Error");
			oDaysInput.setValueStateText(bDaysOk ? "" : this.getText("mpBillableDaysNegative"));
			if (!bDaysOk) {
				return;
			}

			this._save(PROJECTS_SERVICE + "?cmd=new", {
				OrgID: this._sOrgId,
				ProjectKey: "",
				ProjectDesc: oForm.ProjectDesc.trim(),
				ClientKey: oForm.ClientKey,
				ProjectTypeKey: oForm.ProjectTypeKey,
				StartDate: this._isoDate(oForm.StartDate),
				EndDate: this._isoDate(oForm.EndDate),
				PriorityKey: oForm.PriorityKey || "",
				PONumber: oForm.PONumber || "",
				POValue: String(oForm.POValue || "0"),
				CreatedOn: this._today(),
				CreatedBy: "",
				IsTimeBookingAllowed: oForm.TimeBooking ? "Y" : "N",
				ProjectManagerID: oForm.ProjectManagerID || "",
				TotBillableDays: String(oForm.TotBillableDays || "0"),
				ProjectTask: (oForm.taskKeys || []).map(function (sTaskKey) {
					return { TaskKey: sTaskKey };
				})
			}, "mpCreated", "mpErrorCreate").then(function (oResult) {
				this._closeDialog("_pAddProjectDialog");
				return this._loadProjects().then(function () {
					// As in the design, the new project opens straight away.
					if (oResult && oResult.ProjectKey) {
						return this._showProject({ ProjectKey: oResult.ProjectKey, ClientKey: oForm.ClientKey });
					}
					return null;
				}.bind(this));
			}.bind(this)).catch(function () { /* reported by _save */ });
		},

		/* =========================================================== */
		/* resourcing                                                  */
		/* =========================================================== */

		/**
		 * Narrows the Resourcing table to the resources whose name contains the search text.
		 */
		onResourceSearch: function (oEvent) {
			// liveChange gives newValue, search (Enter or the clear button) gives query
			var sQuery = oEvent.getId() === "liveChange" ? oEvent.getParameter("newValue") : oEvent.getParameter("query");
			sQuery = (sQuery || "").trim();
			var aFilters = sQuery ? [new Filter("FullName", FilterOperator.Contains, sQuery)] : [];
			this.byId("projectAssignmentTable").getBinding("items").filter(aFilters);
		},

		onAddAssignment: function () {
			// Somebody already on the project is edited from their row, not assigned a
			// second time, so the picker only offers the people who are not on it yet.
			var aAssigned = (this.getModel("mpTabs").getProperty("/assignments") || []).map(function (oAssignment) {
				return oAssignment.EmpID;
			});

			this.getModel("mpForm").setData({
				mode: "new",
				resources: (this.getModel("mp").getProperty("/managers") || []).filter(function (oResource) {
					return aAssigned.indexOf(oResource.EmpID) === -1;
				}),
				AssignmentID: "",
				EmpID: "",
				schemes: this._billingOptions(),
				schemeKey: "",
				BillingID: "",
				DayRate: "",
				BillableDays: "",
				StartDate: null,
				IsActive: "Y",
				SupportLine: "",
				IsSupportAdmin: false,
				firstLine: this._firstLine(),
				taskKeys: []
			});
			this._openDialog("_pAssignmentDialog", "bsx.hrx.hrx2026.fragment.AssignmentDialog");
		},

		onEditAssignment: function (oEvent) {
			var oAssignment = oEvent.getSource().getBindingContext("mpTabs").getObject();

			this.getModel("mpForm").setData({
				mode: "edit",
				// The picker is locked on an edit, but it still has to hold the person
				// being edited to show their name.
				resources: this.getModel("mp").getProperty("/managers") || [],
				AssignmentID: oAssignment.ASSIGNMENTID,
				EmpID: oAssignment.EmpID,
				schemes: this._billingOptions(),
				schemeKey: BillingSchemes.keyOf(oAssignment.BillingID, this.getModel("mp").getProperty("/billing")),
				BillingID: oAssignment.BillingID || "",
				DayRate: formatter.clean(oAssignment.DayRate),
				DayCost: formatter.clean(oAssignment.DayCost),
				BillableDays: formatter.clean(oAssignment.BillableDays),
				StartDate: formatter.toDate(oAssignment.AssignmentStartDate || oAssignment.StartDate),
				IsActive: oAssignment.IsActive || "Y",
				SupportLine: oAssignment.SupportLine || "",
				IsSupportAdmin: !!oAssignment.IsSupportAdmin,
				firstLine: this._firstLine(),
				taskKeys: (oAssignment.TaskAssigned || []).map(function (oTask) {
					return oTask.ProjectTaskKey || oTask.TaskKey;
				})
			});
			this._openDialog("_pAssignmentDialog", "bsx.hrx.hrx2026.fragment.AssignmentDialog");
		},

		onCancelAssignment: function () {
			this._closeDialog("_pAssignmentDialog");
		},

		/**
		 * Who is the project's first line now (one per project, for SupportX).
		 * @returns {object|null} { EmpID, FullName }, or null when nobody is
		 */
		_firstLine: function () {
			var oFirst = (this.getModel("mpTabs").getProperty("/assignments") || []).filter(function (oAssignment) {
				return oAssignment.SupportLine === "FIRST";
			})[0];
			return oFirst ? { EmpID: oFirst.EmpID, FullName: oFirst.FullName } : null;
		},

		/**
		 * The Assign resource dialog's note when First line is picked for someone while
		 * another person has it: saving moves it to them.
		 * @param {string} sSupportLine the line picked
		 * @param {string} sEmpId the resource in the dialog
		 * @param {object|null} oFirstLine the project's first line now
		 * @returns {string} the note, or "" when nobody else is first line
		 */
		formatFirstLineMove: function (sSupportLine, sEmpId, oFirstLine) {
			if (sSupportLine !== "FIRST" || !oFirstLine || oFirstLine.EmpID === sEmpId) {
				return "";
			}
			var oResource = (this.getModel("mpForm").getProperty("/resources") || []).filter(function (oPerson) {
				return oPerson.EmpID === sEmpId;
			})[0];
			return this.getText("mpFirstLineMoves", [oFirstLine.FullName, oResource ? oResource.FullName : this.getText("mpThisResource")]);
		},

		/**
		 * @param {string} sSupportLine FIRST or SECOND
		 * @returns {string} how the resources table's pill shows it
		 */
		formatSupportLine: function (sSupportLine) {
			return this.getText(sSupportLine === "FIRST" ? "mpSupportFirst" : "mpSupportSecond");
		},

		/**
		 * The billing schemes the Assign resource dialog offers: by office, as the
		 * live app has them (see model/BillingSchemes).
		 * @returns {Array<object>} key, text and the default day rate shown beside it
		 */
		_billingOptions: function () {
			return BillingSchemes.OPTIONS.map(function (oOption) {
				return {
					key: oOption.key,
					text: this.getText(oOption.textKey),
					rateText: oOption.dayRate === null ? "" : this.getText("mpBillingRate", [oOption.dayRate])
				};
			}, this);
		},

		/**
		 * Picking a billing scheme fills in its office's default day rate, which stays
		 * editable; a custom rate is left for the user to type.
		 * @param {sap.ui.base.Event} oEvent the selection change event
		 */
		onBillingSchemeChange: function (oEvent) {
			var oOption = BillingSchemes.option(oEvent.getSource().getSelectedKey());
			if (oOption && oOption.dayRate !== null) {
				this.getModel("mpForm").setProperty("/DayRate", String(oOption.dayRate));
			}
		},

		onSaveAssignment: function () {
			var oForm = this.getModel("mpForm").getData();
			var oDetail = this.getModel("mpDetail").getData();
			var bEdit = oForm.mode === "edit";

			var bPicked = this._validateSelection([
				{ id: "assignmentResource", value: oForm.EmpID },
				{ id: "assignmentBilling", value: oForm.schemeKey }
			], true);
			var bFilled = this._validateRequired([
				{ id: "assignmentDayRate", value: oForm.DayRate },
				{ id: "assignmentDays", value: oForm.BillableDays }
			], true);
			if (!bPicked || !bFilled) {
				Toast.error(this.getText("mpMandatory"));
				return;
			}

			// The chosen office's record in the service. On an edit that keeps a scheme
			// of no office (Custom), the assignment's own record stays as it is.
			var sBillingId = BillingSchemes.billingId(oForm.schemeKey, this.getModel("mp").getProperty("/billing"));
			if (!sBillingId && bEdit && oForm.schemeKey === BillingSchemes.keyOf(oForm.BillingID, this.getModel("mp").getProperty("/billing"))) {
				sBillingId = oForm.BillingID;
			}
			if (!sBillingId) {
				var oOption = BillingSchemes.option(oForm.schemeKey);
				MessageBox.error(this.getText("mpBillingNotInService", [oOption ? this.getText(oOption.textKey) : oForm.schemeKey]));
				return;
			}
			oForm.BillingID = sBillingId;

			var fDayRate = parseFloat(oForm.DayRate) || 0;
			var fDays = parseFloat(oForm.BillableDays) || 0;
			var aTasks = (oForm.taskKeys || []).map(function (sTaskKey) {
				return { ProjectTaskKey: sTaskKey };
			});

			var oPayload = bEdit ? {
				AssignmentID: oForm.AssignmentID,
				BillingID: oForm.BillingID,
				DayRate: String(fDayRate),
				DayCost: String(oForm.DayCost || ""),
				BillableDays: String(fDays),
				TotalCharge: String(fDayRate * fDays),
				StartDate: this._isoDate(oForm.StartDate),
				ProjectID: oDetail.ProjectKey,
				EmpID: oForm.EmpID,
				IsActive: oForm.IsActive || "Y",
				SupportLine: oForm.SupportLine || "",
				IsSupportAdmin: !!oForm.IsSupportAdmin,
				TaskAssigned: aTasks
			} : {
				OrgID: this._sOrgId,
				EmpID: oForm.EmpID,
				ProjectID: oDetail.ProjectKey,
				BillingID: oForm.BillingID,
				DayRate: String(fDayRate),
				DayCost: String(oForm.DayCost || ""),
				Currency: "GBP",
				BillableDays: String(fDays),
				TotalCharge: String(fDayRate * fDays),
				StartDate: this._isoDate(oForm.StartDate),
				EndDate: "",
				IsActive: "Y",
				SupportLine: oForm.SupportLine || "",
				IsSupportAdmin: !!oForm.IsSupportAdmin,
				TaskAssigned: aTasks
			};

			// The service expects a PUT for edits and a POST for new assignments.
			this._save(ASSIGNMENTS_SERVICE + (bEdit ? "?cmd=edit" : "?cmd=new"), oPayload,
				bEdit ? "mpAssignmentUpdated" : "mpAssignmentCreated", "mpErrorAssignmentSave",
				bEdit ? "PUT" : "POST").then(function () {
					this._closeDialog("_pAssignmentDialog");
					return this._loadAssignments(oDetail.ProjectKey);
				}.bind(this)).catch(function () { /* reported by _save */ });
		},

		onReleaseAssignment: function (oEvent) {
			var oAssignment = oEvent.getSource().getBindingContext("mpTabs").getObject();
			var sProjectKey = this.getModel("mpView").getProperty("/selectedId");

			this._confirm(
				this.getText("mpConfirmReleaseTitle"),
				this.getText("mpConfirmRelease", [oAssignment.FullName]),
				this.getText("mpRelease")
			).then(function (bConfirmed) {
				if (!bConfirmed) {
					return;
				}
				this._save(ASSIGNMENTS_SERVICE + "?cmd=release", {
					orgID: oAssignment.OrgID || this._sOrgId,
					empID: oAssignment.EmpID,
					projectID: oAssignment.ProjectKey || sProjectKey
				}, "mpAssignmentReleased", "mpErrorAssignmentRelease", "PUT").then(function () {
					return this._loadAssignments(sProjectKey);
				}.bind(this)).catch(function () { /* reported by _save */ });
			}.bind(this));
		},

		/**
		 * Puts a released resource back on the project.
		 * @param {sap.ui.base.Event} oEvent the Re-assign button's press event
		 */
		onReassignAssignment: function (oEvent) {
			var oAssignment = oEvent.getSource().getBindingContext("mpTabs").getObject();
			var sProjectKey = this.getModel("mpView").getProperty("/selectedId");

			this._save(ASSIGNMENTS_SERVICE + "?cmd=reassign", {
				orgID: oAssignment.OrgID || this._sOrgId,
				empID: oAssignment.EmpID,
				projectID: oAssignment.ProjectKey || sProjectKey
			}, "mpAssignmentReassigned", "mpErrorAssignmentReassign", "PUT").then(function () {
				return this._loadAssignments(sProjectKey);
			}.bind(this)).catch(function () { /* reported by _save */ });
		},

		/* =========================================================== */
		/* client team                                                 */
		/* =========================================================== */

		/**
		 * The client's support users (Manage Clients › Support Team) who are on this
		 * project's team: those are the people who see the project in SupportX.
		 * @param {string} sProjectKey the project
		 * @param {string} sClientKey the project's client
		 * @returns {Promise} resolved once the tab is filled
		 */
		_loadClientTeam: function (sProjectKey, sClientKey) {
			return this._withTabBusy(Promise.all([
				Hrx.list("ProjectClientTeam", { $filter: "Project_ID eq " + Hrx.literal(sProjectKey) }),
				Hrx.list("ClientUsers", { $filter: "Client_ID eq " + Hrx.literal(sClientKey), $orderby: "FirstName,LastName" })
			]).then(function (aResults) {
				var mOnTeam = {};
				aResults[0].forEach(function (oRow) {
					mOnTeam[oRow.ClientUser_ID] = oRow;
				});
				var aUsers = aResults[1].map(function (oUser) {
					var oRow = mOnTeam[oUser.ID];
					return {
						ID: oUser.ID,
						name: ((oUser.FirstName || "") + " " + (oUser.LastName || "")).trim(),
						email: oUser.Email || "",
						isAdmin: oUser.IsAdmin === true,
						isActive: oUser.IsActive !== false,
						teamRowId: oRow ? oRow.ID : "",
						onTeam: !!oRow && oRow.IsActive !== false
					};
				});
				this.getModel("mpTabs").setProperty("/clientUsers", aUsers);
				this.getModel("mpTabs").setProperty("/team", aUsers.filter(function (oUser) {
					return oUser.onTeam;
				}));
			}.bind(this)), "mpErrorClientTeam");
		},

		/**
		 * Opens the client's support users to tick who is on the project's team. Users
		 * made inactive in Manage Clients are only listed while they are still on it.
		 */
		onEditClientTeam: function () {
			var aUsers = (this.getModel("mpTabs").getProperty("/clientUsers") || []).filter(function (oUser) {
				return oUser.isActive || oUser.onTeam;
			}).map(function (oUser) {
				return Object.assign({}, oUser, { selected: oUser.onTeam });
			});
			this.getModel("mpForm").setData({
				clientName: this.getModel("mpDetail").getProperty("/ClientDesc"),
				users: aUsers
			});
			this._openDialog("_pClientTeamDialog", "bsx.hrx.hrx2026.fragment.ProjectClientTeamDialog");
		},

		onCancelClientTeam: function () {
			this._closeDialog("_pClientTeamDialog");
		},

		/**
		 * Adds the newly ticked users to the project's team and takes off the ones no
		 * longer ticked. Someone taken off earlier is switched back on rather than added
		 * twice.
		 */
		onSaveClientTeam: function () {
			var oViewModel = this.getModel("mpView");
			var sProjectKey = oViewModel.getProperty("/selectedId");
			var sClientKey = oViewModel.getProperty("/selectedClientKey");
			var aChanges = [];

			this.getModel("mpForm").getProperty("/users").forEach(function (oUser) {
				if (oUser.selected && !oUser.onTeam) {
					aChanges.push(oUser.teamRowId ?
						Hrx.update("ProjectClientTeam(" + oUser.teamRowId + ")", { IsActive: true }) :
						Hrx.create("ProjectClientTeam", { Project_ID: sProjectKey, ClientUser_ID: oUser.ID, IsActive: true }));
				} else if (!oUser.selected && oUser.onTeam) {
					aChanges.push(Hrx.remove("ProjectClientTeam(" + oUser.teamRowId + ")"));
				}
			});
			if (!aChanges.length) {
				this._closeDialog("_pClientTeamDialog");
				return;
			}

			oViewModel.setProperty("/saving", true);
			Promise.all(aChanges).then(function () {
				oViewModel.setProperty("/saving", false);
				this._closeDialog("_pClientTeamDialog");
				MessageToast.show(this.getText("mpClientTeamSaved"));
				return this._loadClientTeam(sProjectKey, sClientKey);
			}.bind(this)).catch(function (oError) {
				oViewModel.setProperty("/saving", false);
				this._showError("mpErrorClientTeamSave", oError);
				// Some changes may have gone through; show the team as it now is.
				return this._loadClientTeam(sProjectKey, sClientKey);
			}.bind(this));
		},

		/* =========================================================== */
		/* attachments                                                 */
		/* =========================================================== */

		/**
		 * Reads the chosen file and posts it to the attachment service as base64.
		 * @param {sap.ui.base.Event} oEvent the FileUploader change event
		 */
		onAttachmentChange: function (oEvent) {
			var aFiles = oEvent.getParameter("files");
			var oFile = aFiles && aFiles[0];
			var oUploader = oEvent.getSource();
			if (!oFile) {
				return;
			}

			var sProjectKey = this.getModel("mpView").getProperty("/selectedId");
			var oReader = new FileReader();

			oReader.onload = function (oLoadEvent) {
				// The service stores the raw base64 payload without the data: prefix.
				var sBase64 = String(oLoadEvent.target.result).split(",")[1] || "";

				this._save(ATTACHMENTS_SERVICE + "?cmd=new", {
					orgID: this._sOrgId,
					projectID: sProjectKey,
					fileName: oFile.name,
					fileType: oFile.type,
					attachment: sBase64,
					empID: "",
					uploadedOn: this._today()
				}, "mpAttachmentUploaded", "mpErrorAttachmentUpload").then(function () {
					oUploader.setValue("");
					return this._loadAttachments(sProjectKey);
				}.bind(this)).catch(function () {
					oUploader.setValue("");
				});
			}.bind(this);

			oReader.readAsDataURL(oFile);
		},

		onAttachmentTypeMismatch: function (oEvent) {
			Toast.error(this.getText("mpErrorFileType", [oEvent.getParameter("fileType")]));
		},

		/**
		 * Opens a stored attachment: from SAP Document Management when it is kept there
		 * (url), otherwise from the content the original service sends with the list.
		 * @param {sap.ui.base.Event} oEvent the button press event
		 */
		onDownloadAttachment: function (oEvent) {
			var oAttachment = oEvent.getSource().getBindingContext("mpTabs").getObject();
			if (oAttachment.url) {
				window.open(oAttachment.url, "_blank", "noopener");
				return;
			}
			var sContent = oAttachment.Attachment || "";

			if (!sContent) {
				Toast.error(this.getText("mpErrorAttachmentEmpty"));
				return;
			}

			var sHref = sContent.indexOf("data:") === 0
				? sContent
				: "data:" + (oAttachment.FileType || "application/octet-stream") + ";base64," + sContent;

			var oLink = document.createElement("a");
			oLink.href = sHref;
			oLink.download = oAttachment.FileName || "attachment";
			document.body.appendChild(oLink);
			oLink.click();
			document.body.removeChild(oLink);
		},

		onDeleteAttachment: function (oEvent) {
			var oAttachment = oEvent.getSource().getBindingContext("mpTabs").getObject();
			var sProjectKey = this.getModel("mpView").getProperty("/selectedId");

			this._confirm(
				this.getText("mpConfirmDeleteAttachmentTitle"),
				this.getText("mpConfirmDeleteAttachment", [oAttachment.FileName]),
				this.getText("mpDeleteAttachment")
			).then(function (bConfirmed) {
				if (!bConfirmed) {
					return;
				}
				this._save(ATTACHMENTS_SERVICE + "?cmd=delete", {
					attachmentID: oAttachment.AttachmentID,
					orgID: this._sOrgId,
					projectID: sProjectKey
				}, "mpAttachmentDeleted", "mpErrorAttachmentDelete").then(function () {
					return this._loadAttachments(sProjectKey);
				}.bind(this)).catch(function () { /* reported by _save */ });
			}.bind(this));
		},

		/* =========================================================== */
		/* formatters                                                  */
		/* =========================================================== */

		/**
		 * @param {Date|string} vDate any date shape the services return
		 * @returns {string} the date as the design writes it, e.g. "1 Apr 2020"
		 */
		formatDay: function (vDate) {
			var oDate = formatter.toDate(vDate);
			return oDate ? DAY_FORMAT.format(oDate) : "";
		},

		/**
		 * @param {Date|string} vFrom the project's start
		 * @param {Date|string} vTo the project's end
		 * @returns {string} "1 Apr 2020 – 31 Dec 2029", or whichever end is known
		 */
		/**
		 * A project whose end date has passed but is still open for booking - the PMO
		 * may want to close it or move its end date.
		 * @param {string} sBookingAllowed IsTimeBookingAllowed, "Y" or "N"
		 * @param {string|Date} vEnd the project's end date
		 * @returns {boolean} true when it ended before today and can still be booked
		 */
		isOutOfDateButBookable: function (sBookingAllowed, vEnd) {
			var oEnd = formatter.toDate(vEnd);
			var oToday = new Date();
			oToday.setHours(0, 0, 0, 0);
			return sBookingAllowed === "Y" && !!oEnd && oEnd < oToday;
		},

		formatDateRange: function (vFrom, vTo) {
			var sFrom = this.formatDay(vFrom);
			var sTo = this.formatDay(vTo);
			if (sFrom && sTo) {
				return sFrom + " – " + sTo;
			}
			return sFrom || sTo;
		},

		/**
		 * @param {string|number} vAmount a day rate or day cost
		 * @returns {string} "£525/day", or a dash when there is none
		 */
		formatPerDay: function (vAmount) {
			var fAmount = parseFloat(vAmount);
			if (!fAmount) {
				return "—";
			}
			return this.getText("mpPerDay", [formatter.money(fAmount)]);
		},

		/**
		 * @param {Array<object>} aAreas the areas a resource works in: [{ TaskDesc }]
		 * @returns {string} their names, comma separated, or a dash when there are none
		 */
		/**
		 * @param {string|number} vDays an assignment's billable days
		 * @returns {string} the days, or a dash when none are set
		 */
		formatDays: function (vDays) {
			var fDays = parseFloat(vDays);
			return fDays ? String(fDays) : "—";
		},

		/**
		 * An assignment's cost: its day rate times its billable days.
		 * @param {string|number} vDayRate the day rate
		 * @param {string|number} vDays the billable days
		 * @returns {string} e.g. "£9,500", or a dash when either is missing
		 */
		formatAssignmentCost: function (vDayRate, vDays) {
			var fRate = parseFloat(vDayRate);
			var fDays = parseFloat(vDays);
			if (!fRate || !fDays) {
				return "—";
			}
			return formatter.money(fRate * fDays);
		},

		formatAreaList: function (aAreas) {
			var aNames = (aAreas || []).map(function (oArea) {
				return oArea.TaskDesc;
			}).filter(Boolean);
			return aNames.length ? aNames.join(", ") : "—";
		},

		/**
		 * Whether an area chip is on.
		 * @param {string} sTaskKey the chip's area
		 * @param {Array<string>} aSelectedKeys the areas chosen
		 * @returns {boolean} true when the area is among them
		 */
		isAreaSelected: function (sTaskKey, aSelectedKeys) {
			return (aSelectedKeys || []).indexOf(sTaskKey) !== -1;
		},

		/* =========================================================== */
		/* area chips                                                  */
		/* =========================================================== */

		/**
		 * A chip on the Info tab: adds the area to the project, or takes it off.
		 * @param {sap.ui.base.Event} oEvent the chip's press event
		 */
		onToggleProjectArea: function (oEvent) {
			var sTaskKey = oEvent.getSource().getBindingContext("mp").getProperty("TaskKey");
			this._toggleArea(this.getModel("mpDetail"), sTaskKey);
		},

		/**
		 * A chip in the assignment modal: the resource works in that area, or not.
		 * @param {sap.ui.base.Event} oEvent the chip's press event
		 */
		onToggleAssignmentArea: function (oEvent) {
			var sTaskKey = oEvent.getSource().getBindingContext("mpDetail").getProperty("TaskKey");
			this._toggleArea(this.getModel("mpForm"), sTaskKey);
		},

		/**
		 * The + after the area chips: opens a box to type a new area's name.
		 */
		onStartAddArea: function () {
			var oViewModel = this.getModel("mpView");
			oViewModel.setProperty("/newAreaName", "");
			oViewModel.setProperty("/addingArea", true);
			setTimeout(function () {
				this.byId("projectNewArea").focus();
			}.bind(this), 0);
		},

		onCancelAddArea: function () {
			this.getModel("mpView").setProperty("/addingArea", false);
		},

		/**
		 * Adds the typed area to the shared list of project areas, so every project can
		 * use it, and switches it on for this project. An area that already exists (in
		 * any capitals) is just switched on. Like the other chips, the project keeps it
		 * once Save is pressed.
		 */
		onAddArea: function () {
			var oViewModel = this.getModel("mpView");
			var oModel = this.getModel("mp");
			var sName = (oViewModel.getProperty("/newAreaName") || "").trim();
			if (!sName) {
				return;
			}

			var oExisting = (oModel.getProperty("/tasks") || []).filter(function (oTask) {
				return (oTask.TaskDesc || "").toLowerCase() === sName.toLowerCase();
			})[0];
			if (oExisting) {
				this._switchAreaOn(oExisting.TaskKey);
				oViewModel.setProperty("/addingArea", false);
				return;
			}

			oViewModel.setProperty("/saving", true);
			Hrx.create("ProjectAreas", { AreaName: sName, IsActive: true }).then(function (oCreated) {
				var aTasks = (oModel.getProperty("/tasks") || []).concat([{ TaskKey: oCreated.ID, TaskDesc: oCreated.AreaName }]);
				aTasks.sort(function (a, b) {
					return (a.TaskDesc || "").localeCompare(b.TaskDesc || "");
				});
				oModel.setProperty("/tasks", aTasks);
				this._switchAreaOn(oCreated.ID);
				oViewModel.setProperty("/saving", false);
				oViewModel.setProperty("/addingArea", false);
				MessageToast.show(this.getText("mpAreaAdded", [sName]));
			}.bind(this)).catch(function (oError) {
				oViewModel.setProperty("/saving", false);
				this._showError("mpErrorAreaAdd", oError);
			}.bind(this));
		},

		/**
		 * The - after the area chips: lists the areas no project and no resource uses,
		 * so one added by mistake can be taken away. Areas in use are never offered.
		 */
		onOpenRemoveArea: function () {
			var oForm = this.getModel("mpForm");
			oForm.setData({ areas: [], loading: true });
			this._openDialog("_pAreaRemoveDialog", "bsx.hrx.hrx2026.fragment.ProjectAreaRemoveDialog");

			Promise.all([
				Hrx.list("ProjectAreaAssignments", { $select: "Area_ID" }),
				Hrx.list("ResourceAreaAssignments", { $select: "Area_ID" })
			]).then(function (aLists) {
				var aUsedIds = aLists[0].concat(aLists[1]).map(function (oRow) {
					return oRow.Area_ID;
				});
				oForm.setProperty("/areas", (this.getModel("mp").getProperty("/tasks") || []).filter(function (oTask) {
					return aUsedIds.indexOf(oTask.TaskKey) === -1;
				}));
				oForm.setProperty("/loading", false);
			}.bind(this)).catch(function (oError) {
				oForm.setProperty("/loading", false);
				this._closeDialog("_pAreaRemoveDialog");
				this._showError("mpErrorAreaUsage", oError);
			}.bind(this));
		},

		/**
		 * Hides an unused area from every project (IsActive false). The row stays in
		 * the HRX service, so it could be switched back on there.
		 * @param {sap.ui.base.Event} oEvent the list's delete event
		 */
		onRemoveArea: function (oEvent) {
			var oArea = oEvent.getParameter("listItem").getBindingContext("mpForm").getObject();
			var oViewModel = this.getModel("mpView");

			MessageBox.confirm(this.getText("mpRemoveAreaConfirm", [oArea.TaskDesc]), {
				onClose: function (sAction) {
					if (sAction !== MessageBox.Action.OK) {
						return;
					}
					oViewModel.setProperty("/saving", true);
					Hrx.update("ProjectAreas(" + oArea.TaskKey + ")", { IsActive: false }).then(function () {
						var fnOthers = function (oTask) {
							return oTask.TaskKey !== oArea.TaskKey;
						};
						this.getModel("mp").setProperty("/tasks", this.getModel("mp").getProperty("/tasks").filter(fnOthers));
						this.getModel("mpForm").setProperty("/areas", this.getModel("mpForm").getProperty("/areas").filter(fnOthers));
						// It may have been switched on here but not saved yet.
						this.getModel("mpDetail").setProperty("/taskKeys", (this.getModel("mpDetail").getProperty("/taskKeys") || []).filter(function (sKey) {
							return sKey !== oArea.TaskKey;
						}));
						oViewModel.setProperty("/saving", false);
						MessageToast.show(this.getText("mpAreaRemoved", [oArea.TaskDesc]));
					}.bind(this)).catch(function (oError) {
						oViewModel.setProperty("/saving", false);
						this._showError("mpErrorAreaRemove", oError);
					}.bind(this));
				}.bind(this)
			});
		},

		onCloseRemoveArea: function () {
			this._closeDialog("_pAreaRemoveDialog");
		},

		_switchAreaOn: function (sTaskKey) {
			var oDetail = this.getModel("mpDetail");
			if ((oDetail.getProperty("/taskKeys") || []).indexOf(sTaskKey) === -1) {
				this._toggleArea(oDetail, sTaskKey);
			}
		},

		_toggleArea: function (oModel, sTaskKey) {
			var aSelectedKeys = (oModel.getProperty("/taskKeys") || []).slice();
			var iIndex = aSelectedKeys.indexOf(sTaskKey);

			if (iIndex === -1) {
				aSelectedKeys.push(sTaskKey);
			} else {
				aSelectedKeys.splice(iIndex, 1);
			}
			// A new array, so the chips' pressed bindings see the change.
			oModel.setProperty("/taskKeys", aSelectedKeys);
		},

		/* =========================================================== */
		/* confirmation modal                                          */
		/* =========================================================== */

		/**
		 * Asks before something that cannot be undone, in the design's modal.
		 * @param {string} sTitle the modal title, e.g. "Release resource"
		 * @param {string} sText the question
		 * @param {string} sAction the red button's text, e.g. "Release"
		 * @returns {Promise<boolean>} true when confirmed, false when cancelled
		 */
		_confirm: function (sTitle, sText, sAction) {
			this.getModel("mpConfirm").setData({ title: sTitle, text: sText, action: sAction });

			return new Promise(function (resolve) {
				this._fnConfirmResolve = resolve;
				this._bConfirmed = false;
				this._openDialog("_pConfirmDialog", "bsx.hrx.hrx2026.fragment.ProjectConfirmDialog");
			}.bind(this));
		},

		onConfirmAction: function () {
			this._bConfirmed = true;
			this._closeDialog("_pConfirmDialog");
		},

		onConfirmCancel: function () {
			this._closeDialog("_pConfirmDialog");
		},

		/** Answers _confirm once the modal has closed, however it was closed. */
		onConfirmDialogClosed: function () {
			if (this._fnConfirmResolve) {
				this._fnConfirmResolve(this._bConfirmed);
				this._fnConfirmResolve = null;
			}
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

		_save: function (sUrl, oPayload, sSuccessKey, sErrorKey, sMethod) {
			var oViewModel = this.getModel("mpView");
			oViewModel.setProperty("/saving", true);

			return this._request(sUrl, {
				method: sMethod || "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(oPayload)
			}).then(function (oResult) {
				oViewModel.setProperty("/saving", false);
				MessageToast.show(oResult.msg || this.getText(sSuccessKey));
				return oResult;
			}.bind(this)).catch(function (oError) {
				oViewModel.setProperty("/saving", false);
				this._showError(sErrorKey, oError);
				throw oError;
			}.bind(this));
		},

		/**
		 * Marks each empty field red.
		 * @param {Array<{id: string, value: any}>} aFields the fields and their values
		 * @param {boolean} [bQuiet] true to leave the toast to the caller
		 * @returns {boolean} true when all are filled in
		 */
		_validateRequired: function (aFields, bQuiet) {
			var bValid = true;

			aFields.forEach(function (oField) {
				var oControl = this.byId(oField.id);
				var bFilled = !!String(oField.value === undefined || oField.value === null ? "" : oField.value).trim();
				RequiredFields.mark(oControl, bFilled, this.getText("mpMandatory"));
				bValid = bValid && bFilled;
			}, this);

			if (!bValid && !bQuiet) {
				Toast.error(this.getText("mpMandatory"));
			}
			return bValid;
		},

		/**
		 * Marks each list with nothing picked red.
		 * @param {Array<{id: string, value: any}>} aFields the lists and their keys
		 * @param {boolean} [bQuiet] true to leave the toast to the caller
		 * @returns {boolean} true when all have a pick
		 */
		_validateSelection: function (aFields, bQuiet) {
			var bValid = true;

			aFields.forEach(function (oField) {
				var oControl = this.byId(oField.id);
				var bFilled = !!oField.value;
				RequiredFields.mark(oControl, bFilled, this.getText("mpMandatory"));
				bValid = bValid && bFilled;
			}, this);

			if (!bValid && !bQuiet) {
				Toast.error(this.getText("mpMandatory"));
			}
			return bValid;
		},

		_read: function (sPath, mParameters) {
			// Backend.read, not a bare model.read: it waits for the service metadata,
			// including the retries Component.js makes after a failed first attempt, so
			// a momentary outage at startup no longer leaves every value help on the
			// page empty for the rest of the session.
			return Backend.read(this.getOwnerComponent().getModel(), sPath, mParameters);
		},

		/**
		 * For an entity set the backend may not have - see Backend.readOptional.
		 * @param {string} sPath the entity set path
		 * @param {object} [mParameters] read parameters
		 * @returns {Promise<object>} the response, or no rows when the set is absent
		 */
		_readOptional: function (sPath, mParameters) {
			return Backend.readOptional(this.getOwnerComponent().getModel(), sPath, mParameters);
		},

		_getJson: function (sUrl) {
			return this._request(sUrl, { method: "GET" });
		},

		_request: function (sUrl, oInit) {
			// Through Backend, which answers from the HRX service where it can.
			return Backend.request(sUrl, oInit);
		},

		_openDialog: function (sCacheKey, sFragmentName) {
			if (!this[sCacheKey]) {
				this[sCacheKey] = Fragment.load({
					id: this.getView().getId(),
					name: sFragmentName,
					controller: this
				}).then(function (oDialog) {
					this.getView().addDependent(oDialog);
					return oDialog;
				}.bind(this));
			}

			return this[sCacheKey].then(function (oDialog) {
				RequiredFields.reset(oDialog);
				oDialog.open();
				return oDialog;
			});
		},

		_closeDialog: function (sCacheKey) {
			if (this[sCacheKey]) {
				this[sCacheKey].then(function (oDialog) {
					oDialog.close();
				});
			}
		},

		_strip: function (oData) {
			return (oData.results || []).map(function (oRow) {
				var oCopy = Object.assign({}, oRow);
				delete oCopy.__metadata;
				return oCopy;
			});
		},

		_isoDate: function (vDate) {
			var oDate = formatter.toDate(vDate);
			if (!oDate) {
				return "";
			}
			var sMonth = String(oDate.getMonth() + 1).padStart(2, "0");
			var sDay = String(oDate.getDate()).padStart(2, "0");
			return oDate.getFullYear() + "-" + sMonth + "-" + sDay;
		},

		_today: function () {
			return this._isoDate(new Date());
		},

		_defaultFilter: function () {
			// As the design opens: every project, booking open or closed.
			return { client: "", timeBooking: "A", manager: "" };
		},

		_emptyTabs: function () {
			return { assignments: [], attachments: [], clientUsers: [], team: [] };
		},

		_resolveOrgId: function () {
			this._sUserEmail = CurrentUser.email(this.getOwnerComponent());
			return CurrentUser.orgId(this.getOwnerComponent());
		},

		_errorText: function (oError) {
			if (!oError) {
				return "";
			}
			if (oError.message) {
				return oError.message;
			}
			if (oError.responseText) {
				try {
					var oBody = JSON.parse(oError.responseText);
					return oBody.msg || (oBody.error && oBody.error.message && oBody.error.message.value) || oError.responseText;
				} catch (oParseError) {
					return oError.responseText;
				}
			}
			return String(oError);
		},

		_showError: function (sTextKey, oError) {
			MessageBox.error(this.getText(sTextKey), {
				details: this._errorText(oError)
			});
		}
	});
});
