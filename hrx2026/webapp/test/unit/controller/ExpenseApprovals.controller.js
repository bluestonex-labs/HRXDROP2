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

	QUnit.module("Expense approvals: expense categories");

	QUnit.test("Admin can add a blank category draft and cancel it", function (assert) {
		var mView = { canAdminister: true, expenseTypeEntryOpen: false };
		var mModel = { expenseTypes: [] };
		var oController = Object.create(ExpenseApprovalsController.prototype);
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
		assert.deepEqual(mModel.expenseTypes[0], { code: "", description: "", requiresReceipt: false, isNew: true }, "new row starts blank and uses only the contract fields");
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
