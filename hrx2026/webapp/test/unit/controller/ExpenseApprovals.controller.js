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
});
