/*global QUnit*/

sap.ui.define([
	"bsx/hrx/hrx2026/model/ExpenseService"
], function (ExpenseService) {
	"use strict";

	QUnit.module("ExpenseService: policy guidance");

	QUnit.test("policyGuidance returns the object the function answers with", function (assert) {
		var done = assert.async();
		var fnOldFetch = window.fetch;
		var oGuidance = { mileageEffectiveFrom: "2026-04-06", carVanFirstRate: 0.55, carVanLaterRate: 0.25 };
		window.fetch = function () {
			return Promise.resolve({ ok: true, status: 200, text: function () { return Promise.resolve(JSON.stringify(oGuidance)); } });
		};

		ExpenseService.policyGuidance().then(function (oResult) {
			window.fetch = fnOldFetch;
			assert.deepEqual(oResult, oGuidance, "a structured function result has no value wrapper");
			done();
		});
	});
});
