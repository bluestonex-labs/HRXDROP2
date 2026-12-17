/*global QUnit*/

sap.ui.define([
	"bsx/hrx/hrx2026/controller/ExpenseApprovals.controller",
	"bsx/hrx/hrx2026/model/ExpenseService"
], function (ExpenseApprovalsController, ExpenseService) {
	"use strict";

	QUnit.module("Expense approvals: review loading");

	QUnit.test("clears old review content until the requested claim is loaded", function (assert) {
		var done = assert.async();
		var fnOldApprovalClaim = ExpenseService.approvalClaim;
		var fnResolveClaim;
		var bDialogOpened = false;
		var mReview = { review: { ID: "old", claimNumber: "OLD-CLAIM" } };
		var mView = { reviewBusy: false, comment: "old comment" };
		var oClaimRow = { ID: "new", mine: true, deciderText: "You" };
		var oController = Object.create(ExpenseApprovalsController.prototype);

		ExpenseService.approvalClaim = function () {
			return new Promise(function (resolve) { fnResolveClaim = resolve; });
		};
		oController._viewModel = function () {
			return {
				setProperty: function (sPath, vValue) { mView[sPath.slice(1)] = vValue; },
				getProperty: function (sPath) { return mView[sPath.slice(1)]; }
			};
		};
		oController._model = function () {
			return {
				setProperty: function (sPath, vValue) { mReview[sPath.slice(1)] = vValue; },
				getProperty: function (sPath) { return mReview[sPath.slice(1)]; }
			};
		};
		oController._openDialog = function () {
			return Promise.resolve({ open: function () { bDialogOpened = true; } });
		};
		oController._reviewModel = function () {
			return { ID: "new", claimNumber: "EXP-2026-1002" };
		};

		oController.onReview({
			getSource: function () {
				return { getBindingContext: function () { return { getObject: function () { return oClaimRow; } }; } };
			}
		});
		assert.strictEqual(mReview.review, null, "stale claim details are cleared immediately");
		assert.strictEqual(mView.reviewBusy, true, "the dialog enters its loading state");

		setTimeout(function () {
			assert.ok(bDialogOpened, "the dialog opens while the claim is loading");
			fnResolveClaim({ ID: "new" });
			setTimeout(function () {
				assert.strictEqual(mReview.review.claimNumber, "EXP-2026-1002", "loaded claim details replace the loading state");
				assert.strictEqual(mView.reviewBusy, false, "loading ends after the claim is read");
				ExpenseService.approvalClaim = fnOldApprovalClaim;
				done();
			}, 0);
		}, 0);
	});

	QUnit.test("groups approval lines and mileage under their trip and keeps legacy rows", function (assert) {
		var oController = Object.create(ExpenseApprovalsController.prototype);
		oController._taxRateFor = function () { return function () { return 0; }; };
		oController._text = function (sKey) { return sKey; };
		oController._mTypes = { FOOD: { description: "Meals" } };
		var oReview = oController._reviewModel({
			ID: "claim-1", country: "UK", currency: "GBP", claimPeriod: "2026-12-03", totalGross: 12, totalNet: 12, totalVAT: 0,
			trips: [{ ID: "trip-1", reason: "Client visit", startDate: "2026-12-03", endDate: "2026-12-03", rechargeable: true, projectCode: "P01", projectName: "Project" }],
			items: [
				{ ID: "item-1", trip_ID: "trip-1", expenseDate: "2026-12-03", expenseType_code: "FOOD", merchant: "Cafe North", grossAmount: 12, netAmount: 12, vatAmount: 0 },
				{ ID: "legacy", expenseDate: "2026-12-03", expenseType_code: "FOOD", grossAmount: 0, netAmount: 0, vatAmount: 0 }
			],
			mileageClaims: [{ ID: "mile-1", trip_ID: "trip-1", tripDate: "2026-12-03", milesCount: 2, totalAmount: 1 }]
		});

		assert.strictEqual(oReview.groups.length, 2, "trip and legacy unassigned groups are present");
		assert.strictEqual(oReview.groups[0].title, "Client visit", "trip reason labels the group");
		assert.strictEqual(oReview.groups[0].items[0].typeText, "Cafe North", "merchant is the line title");
		assert.strictEqual(oReview.groups[0].mileageClaims[0].ID, "mile-1", "mileage is grouped with its trip");
		assert.strictEqual(oReview.groups[1].items[0].ID, "legacy", "legacy tripless approvals remain visible");
	});

	QUnit.test("the review shows the line description and marks a line bought outside the UK", function (assert) {
		var oController = Object.create(ExpenseApprovalsController.prototype);
		oController._taxRateFor = function () { return function () { return 0; }; };
		oController._text = function (sKey) { return sKey; };
		oController._mTypes = { OTHER: { description: "Other business expense" } };
		var oReview = oController._reviewModel({
			ID: "claim-2", country: "UK", currency: "GBP", claimPeriod: "2026-12",
			trips: [{ ID: "trip-1", reason: "Client visit" }],
			items: [
				{ ID: "abroad", trip_ID: "trip-1", expenseDate: "2026-12-03", expenseType_code: "OTHER", reasonForTrip: "Conference pass in Paris", boughtOutsideUK: true, grossAmount: 50, netAmount: 50, vatAmount: 0 },
				{ ID: "home", trip_ID: "trip-1", expenseDate: "2026-12-04", expenseType_code: "OTHER", boughtOutsideUK: false, grossAmount: 5, netAmount: 5, vatAmount: 0 }
			],
			mileageClaims: []
		});
		var mById = {};
		oReview.groups[0].items.forEach(function (oItem) { mById[oItem.ID] = oItem; });

		assert.strictEqual(mById.abroad.reasonForTrip, "Conference pass in Paris", "the employee's description reaches the review line");
		assert.strictEqual(mById.abroad.boughtInText, "eaBoughtInOutsideUK", "a line bought outside the UK says so");
		assert.strictEqual(mById.home.boughtInText, "", "a UK line shows nothing");

		var oIndiaReview = oController._reviewModel({
			ID: "claim-3", country: "IN", currency: "INR", claimPeriod: "2026-12",
			trips: [{ ID: "trip-1", reason: "Customer workshop" }],
			items: [{ ID: "abroad", trip_ID: "trip-1", expenseDate: "2026-12-03", expenseType_code: "OTHER", boughtOutsideUK: true, grossAmount: 50, netAmount: 50, vatAmount: 0 }],
			mileageClaims: []
		});
		assert.strictEqual(oIndiaReview.groups[0].items[0].boughtInText, "eaBoughtInOutsideIndia", "on an India claim a line bought abroad says Outside India");

		return fetch(sap.ui.require.toUrl("bsx/hrx/hrx2026/fragment/ExpenseReviewDialog.fragment.xml")).then(function (oResponse) {
			return oResponse.text();
		}).then(function (sXml) {
			assert.ok(sXml.indexOf("{ea>reasonForTrip}") >= 0, "the dialog binds the description");
			assert.ok(sXml.indexOf("{ea>boughtInText}") >= 0, "the dialog binds the Bought in text");
		});
	});

	QUnit.module("Expense approvals: expense categories");

	QUnit.test("Admin can add a blank category draft and cancel it", function (assert) {
		var mView = { canAdminister: true, expenseTypeEntryOpen: false, typeTaxCountry: "UK" };
		var mModel = { expenseTypes: [] };
		var oController = Object.create(ExpenseApprovalsController.prototype);
		oController._text = function (sKey) { return sKey; };
		oController._aTaxTypes = [];
		oController._viewModel = function () {
			return {
				getProperty: function (sPath) { return mView[sPath.slice(1)]; },
				setProperty: function (sPath, vValue) { mView[sPath.slice(1)] = vValue; }
			};
		};
		oController._model = function () {
			return {
				getProperty: function (sPath) { return mModel[sPath.slice(1)]; },
				setProperty: function (sPath, vValue) { mModel[sPath.slice(1)] = vValue; }
			};
		};

		oController.onAddExpenseType();
		assert.deepEqual(mModel.expenseTypes[0], { code: "", description: "", requiresReceipt: false, isNew: true, taxOptions: [{ code: "", text: "eaTaxNone" }], defaultTax: "", defaultTaxSaved: "" }, "new row starts blank, with no default tax");
		assert.strictEqual(mView.expenseTypeEntryOpen, true, "the add action is held while this row is open");

		oController.onCancelExpenseType({
			getSource: function () {
				return { getBindingContext: function () { return { getObject: function () { return mModel.expenseTypes[0]; } }; } };
			}
		});
		assert.strictEqual(mModel.expenseTypes.length, 0, "cancel removes the unsaved row");
		assert.strictEqual(mView.expenseTypeEntryOpen, false, "cancel re-enables Add category");
	});

	QUnit.test("new and existing category saves send only supported fields", function (assert) {
		var oOldCreate = ExpenseService.createExpenseType;
		var oOldSave = ExpenseService.saveExpenseType;
		var oCreated;
		var oSaved;
		var oController = Object.create(ExpenseApprovalsController.prototype);
		oController._viewModel = function () {
			return { getProperty: function () { return true; } };
		};
		oController._model = function () {
			return { getProperty: function () { return [oNewType, oExistingType]; } };
		};
		oController._text = function (sKey) { return sKey; };
		oController._saveExpenseType = function () {};
		var oNewType = { code: "LOCALTEST", description: "Example type", requiresReceipt: true, isNew: true };
		var oExistingType = { code: "EXISTING", description: "Updated name", requiresReceipt: false, isNew: false };
		ExpenseService.createExpenseType = function (oType) {
			oCreated = oType;
			return Promise.resolve();
		};
		ExpenseService.saveExpenseType = function (sCode, oChanges) {
			oSaved = { code: sCode, changes: oChanges };
			return Promise.resolve();
		};

		oController.onSaveExpenseType({ getSource: function () { return { getBindingContext: function () { return { getObject: function () { return oNewType; } }; } }; } });
		oController.onSaveExpenseType({ getSource: function () { return { getBindingContext: function () { return { getObject: function () { return oExistingType; } }; } }; } });

		assert.deepEqual(oCreated, { code: "LOCALTEST", description: "Example type", requiresReceipt: true }, "create excludes UI-only fields");
		assert.strictEqual(oSaved.code, "EXISTING", "existing code is the immutable key");
		assert.deepEqual(oSaved.changes, { description: "Updated name", requiresReceipt: false }, "update sends only editable contract fields");
		ExpenseService.createExpenseType = oOldCreate;
		ExpenseService.saveExpenseType = oOldSave;
	});

	QUnit.test("Settings deep link loads admin settings without checking the approval queue", function (assert) {
		var fnOldCanApprove = ExpenseService.canApprove;
		var fnOldCanAdminister = ExpenseService.canAdminister;
		var fnOldLookups = ExpenseService.lookups;
		var bCanApproveChecked = false;
		var bCanAdministerChecked = false;
		var bLookupsLoaded = false;
		var bSettingsLoaded = false;
		var bQueueLoaded = false;
		var mView = { tab: "awaiting", canApprove: false, canAdminister: false, checked: false };
		var oController = Object.create(ExpenseApprovalsController.prototype);

		ExpenseService.canApprove = function () {
			bCanApproveChecked = true;
			return Promise.resolve(true);
		};
		ExpenseService.canAdminister = function () {
			bCanAdministerChecked = true;
			return Promise.resolve(true);
		};
		ExpenseService.lookups = function () {
			bLookupsLoaded = true;
			return Promise.resolve({ types: [], taxTypes: [], policies: [] });
		};
		oController._viewModel = function () {
			return {
				getProperty: function (sPath) { return mView[sPath.slice(1)]; },
				setProperty: function (sPath, vValue) { mView[sPath.slice(1)] = vValue; }
			};
		};
		oController._publishTopBar = function () {};
		oController._loadSettings = function () {
			bSettingsLoaded = true;
			return Promise.resolve();
		};
		oController._loadAwaiting = function () {
			bQueueLoaded = true;
			return Promise.resolve();
		};

		return oController._onRouteMatched({ getParameter: function (sName) { return sName === "name" ? "expenseapprovalsettings" : {}; } }).then(function () {
			assert.strictEqual(mView.tab, "settings", "the deep link selects Settings before loading data");
			assert.strictEqual(mView.canAdminister, true, "Admin access is checked");
			assert.strictEqual(bCanAdministerChecked, true, "the Admin capability check ran");
			assert.strictEqual(bCanApproveChecked, false, "the claim-queue capability check did not run");
			assert.strictEqual(bLookupsLoaded, true, "reference lookups still load for Settings");
			assert.strictEqual(bSettingsLoaded, true, "settings data is loaded");
			assert.strictEqual(bQueueLoaded, false, "no approval queue is read");
		}).finally(function () {
			ExpenseService.canApprove = fnOldCanApprove;
			ExpenseService.canAdminister = fnOldCanAdminister;
			ExpenseService.lookups = fnOldLookups;
		});
	});

	QUnit.test("the Expense Types table shows each category's default tax for the picked country and saves a change", function (assert) {
		var fnOldSave = ExpenseService.saveTypeTaxDefault;
		var fnOldSaveType = ExpenseService.saveExpenseType;
		var aSaved = [];
		var mView = { canAdminister: true, typeTaxCountry: "UK", expenseTypeEntryOpen: false };
		var mModel = { expenseTypes: [{ code: "FLIGHT", description: "Flight", isNew: false }, { code: "TRAIN", description: "Train", isNew: false }] };
		var oController = Object.create(ExpenseApprovalsController.prototype);
		oController._viewModel = function () {
			return { getProperty: function (sPath) { return mView[sPath.slice(1)]; }, setProperty: function (sPath, vValue) { mView[sPath.slice(1)] = vValue; } };
		};
		oController._model = function () {
			return { getProperty: function (sPath) { return mModel[sPath.slice(1)]; }, setProperty: function (sPath, vValue) { mModel[sPath.slice(1)] = vValue; } };
		};
		oController._text = function (sKey) { return sKey; };
		oController._saveExpenseType = function (pSave) { return pSave; };
		oController._aTaxTypes = [{ country: "UK", code: "STD", description: "Standard", rate: 0.2 }, { country: "UK", code: "ZR", description: "Zero", rate: 0 }, { country: "IN", code: "GST", description: "GST", rate: 0.18 }];
		oController._aTypeTaxDefaults = [{ country: "UK", expenseType_code: "FLIGHT", vatType: "ZR" }, { country: "IN", expenseType_code: "TRAIN", vatType: "GST" }];
		ExpenseService.saveExpenseType = function () { return Promise.resolve(); };
		ExpenseService.saveTypeTaxDefault = function (sCountry, sCode, sVatType, bExists) { aSaved.push([sCountry, sCode, sVatType, bExists]); return Promise.resolve(); };

		oController._showTypeTaxDefaults();
		assert.deepEqual(mModel.expenseTypes.map(function (oType) { return oType.defaultTax; }), ["ZR", ""], "UK: Flight has a default, Train none");
		assert.deepEqual(mModel.expenseTypes[0].taxOptions.map(function (oOption) { return oOption.code; }), ["", "STD", "ZR"], "None plus the country's tax types");

		mView.typeTaxCountry = "IN";
		oController.onTypeTaxCountryChange();
		assert.deepEqual(mModel.expenseTypes.map(function (oType) { return oType.defaultTax; }), ["", "GST"], "India shows its own defaults");

		mView.typeTaxCountry = "UK";
		oController._showTypeTaxDefaults();
		mModel.expenseTypes[0].defaultTax = "";
		mModel.expenseTypes[1].defaultTax = "STD";
		var fnSave = function (oType) {
			return oController.onSaveExpenseType({ getSource: function () { return { getBindingContext: function () { return { getObject: function () { return oType; } }; } }; } });
		};
		fnSave(mModel.expenseTypes[0]);
		fnSave(mModel.expenseTypes[1]);
		fnSave({ code: "TAXI", description: "Taxi", isNew: false, defaultTax: "", defaultTaxSaved: "" });

		return Promise.resolve().then(function () {}).then(function () {
			assert.deepEqual(aSaved, [["UK", "FLIGHT", "", true], ["UK", "TRAIN", "STD", false]], "clearing removes the default, a new default is created, an unchanged row sends nothing");
		}).finally(function () {
			ExpenseService.saveTypeTaxDefault = fnOldSave;
			ExpenseService.saveExpenseType = fnOldSaveType;
		});
	});

	QUnit.test("Settings does not fetch audit entries until an Admin selects the audit log", function (assert) {
		var fnOldPolicies = ExpenseService.policies;
		var fnOldApprovers = ExpenseService.approvers;
		var fnOldEmployees = ExpenseService.employees;
		var fnOldTaxDefaults = ExpenseService.typeTaxDefaults;
		var fnOldExpenseTypes = ExpenseService.expenseTypes;
		var fnOldAuditLog = ExpenseService.auditLog;
		var iAuditReads = 0;
		var mView = { canAdminister: true, auditLoaded: false, auditBusy: false };
		var mModel = { audit: [] };
		var oController = Object.create(ExpenseApprovalsController.prototype);

		ExpenseService.policies = function () { return Promise.resolve([]); };
		ExpenseService.approvers = function () { return Promise.resolve([]); };
		ExpenseService.employees = function () { return Promise.resolve([]); };
		ExpenseService.typeTaxDefaults = function () { return Promise.resolve([]); };
		ExpenseService.expenseTypes = function () { return Promise.resolve([]); };
		ExpenseService.auditLog = function () {
			iAuditReads += 1;
			return Promise.resolve([{ timestamp: "2026-12-01T09:00:00Z", userId: "qa@example.test", action: "Saved" }]);
		};
		oController._viewModel = function () {
			return {
				getProperty: function (sPath) { return mView[sPath.slice(1)]; },
				setProperty: function (sPath, vValue) { mView[sPath.slice(1)] = vValue; }
			};
		};
		oController._model = function () {
			return {
				getProperty: function (sPath) { return mModel[sPath.slice(1)]; },
				setProperty: function (sPath, vValue) { mModel[sPath.slice(1)] = vValue; }
			};
		};
		oController._countryName = function (sCountry) { return sCountry; };
		oController._text = function (sKey) { return sKey; };
		oController._mTypes = {};
		oController._aTaxTypes = [];

		return oController._loadSettings().then(function () {
			assert.strictEqual(iAuditReads, 0, "opening Settings makes no audit request");
			assert.deepEqual(mModel.audit, [], "audit entries are not placed in the view model");
			assert.strictEqual(mView.auditLoaded, false, "the audit table stays hidden");
			return oController.onLoadAuditLog();
		}).then(function () {
			assert.strictEqual(iAuditReads, 1, "an explicit selection loads the audit log");
			assert.strictEqual(mView.auditLoaded, true, "the log becomes visible after it is loaded");
			assert.strictEqual(mModel.audit[0].action, "Saved", "loaded entries are bound for display");
			mView.canAdminister = false;
			return oController.onLoadAuditLog();
		}).then(function () {
			assert.strictEqual(iAuditReads, 1, "a non-Admin cannot trigger another audit read");
		}).finally(function () {
			ExpenseService.policies = fnOldPolicies;
			ExpenseService.approvers = fnOldApprovers;
			ExpenseService.employees = fnOldEmployees;
			ExpenseService.typeTaxDefaults = fnOldTaxDefaults;
			ExpenseService.expenseTypes = fnOldExpenseTypes;
			ExpenseService.auditLog = fnOldAuditLog;
		});
	});
});
