/*global QUnit*/

sap.ui.define([
	"bsx/hrx/hrx2026/controller/Expenses.controller",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"bsx/hrx/hrx2026/model/ExpenseService"
], function (ExpensesController, MessageBox, MessageToast, ExpenseService) {
	"use strict";

	QUnit.module("Expenses controller: deleting a draft");

	QUnit.test("deleting a reopened draft sends one DELETE and returns to the refreshed list", function (assert) {
		var done = assert.async();
		var oOldConfirm = MessageBox.confirm;
		var oOldToast = MessageToast.show;
		var fnOldDiscardDraft = ExpenseService.discardDraft;
		var fnOldDeleteClaim = ExpenseService.deleteClaim;
		var iDraftDeletes = 0;
		var iActiveDeletes = 0;
		var bBackToList = false;

		MessageBox.confirm = function (sText, oOptions) {
			oOptions.onClose(MessageBox.Action.DELETE);
		};
		MessageToast.show = function () {};
		ExpenseService.discardDraft = function () {
			iDraftDeletes += 1;
			return Promise.resolve();
		};
		ExpenseService.deleteClaim = function () {
			iActiveDeletes += 1;
			return Promise.resolve();
		};

		var oController = Object.create(ExpensesController.prototype);
		oController._pWrites = Promise.resolve();
		oController._bNewClaim = false;
		oController._model = function () {
			return { getProperty: function () { return { ID: "claim-1", HasActiveEntity: false }; } };
		};
		oController._viewModel = function () {
			return { setProperty: function () {} };
		};
		oController._text = function (sKey) { return sKey; };
		oController._backToList = function () { bBackToList = true; };
		oController._showError = function (oError) { assert.notOk(oError, "no error"); };

		oController.onDeleteClaim();
		setTimeout(function () {
			MessageBox.confirm = oOldConfirm;
			MessageToast.show = oOldToast;
			ExpenseService.discardDraft = fnOldDiscardDraft;
			ExpenseService.deleteClaim = fnOldDeleteClaim;
			assert.strictEqual(iDraftDeletes, 1, "one draft DELETE");
			assert.strictEqual(iActiveDeletes, 0, "no duplicate active-entity DELETE");
			assert.ok(bBackToList, "the claims list refresh path runs");
			done();
		}, 0);
	});
});
