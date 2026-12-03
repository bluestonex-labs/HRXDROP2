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
});
