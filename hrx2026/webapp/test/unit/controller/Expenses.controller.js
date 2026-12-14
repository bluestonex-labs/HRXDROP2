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

	QUnit.module("Expenses controller: mobile trip fields");

	QUnit.test("date sort toggle decorates and refreshes the shared claim model", function (assert) {
		var bSortDescending = false;
		var iDecorations = 0;
		var iRefreshes = 0;
		var oController = Object.create(ExpensesController.prototype);
		oController._viewModel = function () {
			return {
				getProperty: function () { return bSortDescending; },
				setProperty: function (sPath, bValue) {
					assert.strictEqual(sPath, "/itemSortDescending", "the shared sort preference is updated");
					bSortDescending = bValue;
				}
			};
		};
		oController._decorate = function () { iDecorations += 1; };
		oController._model = function () { return { refresh: function (bForce) { iRefreshes += bForce ? 1 : 0; } }; };

		oController.onToggleItemDateSort();

		assert.strictEqual(bSortDescending, true, "the next order is newest first");
		assert.strictEqual(iDecorations, 1, "all claim views are re-sorted from the same data model");
		assert.strictEqual(iRefreshes, 1, "the model refresh makes the new order visible");
	});

	QUnit.test("Show next scrolls a focused trip field clear of the sticky footer", function (assert) {
		var bFocused = false;
		var oScroller = {
			scrollTop: 0,
			getBoundingClientRect: function () { return { bottom: 844 }; }
		};
		var oBar = { getBoundingClientRect: function () { return { top: 674 }; } };
		var oDomRef = {
			querySelector: function (sSelector) {
				return sSelector === ".sapMPageEnableScrolling" ? oScroller : oBar;
			}
		};
		var oField = {
			focus: function () { bFocused = true; },
			getBoundingClientRect: function () { return { bottom: 700 }; }
		};
		var oController = Object.create(ExpensesController.prototype);
		oController.getView = function () { return { getDomRef: function () { return oDomRef; } }; };

		oController._focusFieldAboveBar(oField);

		assert.ok(bFocused, "the required trip control receives focus");
		assert.strictEqual(oScroller.scrollTop, 38, "the field moves above the sticky footer with a 12px gap");
	});

	QUnit.test("threshold split saves the first band and creates the remaining mileage segment", function (assert) {
		var done = assert.async();
		var oOldUpdateMileage = ExpenseService.updateMileage;
		var oOldMileage = ExpenseService.mileage;
		var oOldAddMileage = ExpenseService.addMileage;
		var oFirstChanges;
		var oRemainder;
		var oClaim = { ID: "claim-split", country: "UK", mileageClaims: [{
			ID: "mileage-first", tripDate: "2026-08-01", destination: "London", reasonForTrip: "Meeting", trip_ID: "trip-1",
			engineType: "Petrol", vehicleType: "OWN_CAR_VAN", passengerCount: 1, milesCount: 1500,
			annualBusinessMilesBeforeSegment: 9000, mileageBandAcknowledged: true, ratePerMile: 0.55
		}] };
		var oController = Object.create(ExpensesController.prototype);
		oController._pWrites = Promise.resolve();
		oController._oPolicyGuidance = { mileageEffectiveFrom: "2026-04-06", mileageEffectiveTo: "2027-04-05", carVanFirstBandMiles: 10000, carVanFirstRate: 0.55, carVanLaterRate: 0.25 };
		oController._model = function () { return { getProperty: function () { return oClaim; } }; };
		oController._flushChanges = function () { return Promise.resolve(); };
		oController._decorate = function () {};
		oController._showError = function (oError) { assert.notOk(oError, "split writes complete without error"); };
		ExpenseService.updateMileage = function (sId, oFields) { oFirstChanges = oFields; return Promise.resolve(); };
		ExpenseService.mileage = function () { return Promise.resolve(Object.assign({}, oClaim.mileageClaims[0], oFirstChanges)); };
		ExpenseService.addMileage = function (sClaimId, oFields) { oRemainder = oFields; return Promise.resolve(Object.assign({ ID: "mileage-second" }, oFields)); };

		oController.onSplitMileageAtBand({ getSource: function () { return { getBindingContext: function () { return { getObject: function () { return oClaim.mileageClaims[0]; } }; } }; } });
		setTimeout(function () {
			ExpenseService.updateMileage = oOldUpdateMileage;
			ExpenseService.mileage = oOldMileage;
			ExpenseService.addMileage = oOldAddMileage;
			assert.strictEqual(oFirstChanges.milesCount, 1000, "the first segment stops at the threshold");
			assert.strictEqual(oFirstChanges.ratePerMile, 0.55, "the first segment uses 55p");
			assert.strictEqual(oRemainder.milesCount, 500, "the remainder preserves the untravelled miles");
			assert.strictEqual(oRemainder.ratePerMile, 0.25, "the remainder uses 25p");
			assert.strictEqual(oRemainder.annualBusinessMilesBeforeSegment, 10000, "the remainder starts at 10,000 annual miles");
			assert.strictEqual(oClaim.mileageClaims.length, 2, "the new split line is added to the claim");
			done();
		}, 0);
	});

	QUnit.test("a split does not acknowledge the remaining segment for the claimant", function (assert) {
		var done = assert.async();
		var oOldUpdateMileage = ExpenseService.updateMileage;
		var oOldMileage = ExpenseService.mileage;
		var oOldAddMileage = ExpenseService.addMileage;
		var oRemainder;
		var oClaim = { ID: "claim-ack", country: "UK", mileageClaims: [{
			ID: "mileage-first", tripDate: "2026-12-08", trip_ID: "trip-1", engineType: "Petrol", vehicleType: "OWN_CAR_VAN",
			passengerCount: 0, milesCount: 50, annualBusinessMilesBeforeSegment: 9990, mileageBandAcknowledged: false, ratePerMile: 0.55
		}] };
		var oController = Object.create(ExpensesController.prototype);
		oController._pWrites = Promise.resolve();
		oController._oPolicyGuidance = { mileageEffectiveFrom: "2026-04-06", mileageEffectiveTo: "2027-04-05", carVanFirstBandMiles: 10000, carVanFirstRate: 0.55, carVanLaterRate: 0.25 };
		oController._model = function () { return { getProperty: function () { return oClaim; } }; };
		oController._flushChanges = function () { return Promise.resolve(); };
		oController._decorate = function () {};
		oController._showError = function (oError) { assert.notOk(oError, "no error"); };
		ExpenseService.updateMileage = function () { return Promise.resolve(); };
		ExpenseService.mileage = function () { return Promise.resolve(oClaim.mileageClaims[0]); };
		ExpenseService.addMileage = function (sClaimId, oFields) { oRemainder = oFields; return Promise.resolve(Object.assign({ ID: "mileage-second" }, oFields)); };

		oController.onSplitMileageAtBand({ getSource: function () { return { getBindingContext: function () { return { getObject: function () { return oClaim.mileageClaims[0]; } }; } }; } });
		setTimeout(function () {
			ExpenseService.updateMileage = oOldUpdateMileage;
			ExpenseService.mileage = oOldMileage;
			ExpenseService.addMileage = oOldAddMileage;
			assert.strictEqual(oRemainder.mileageBandAcknowledged, false, "the new segment is acknowledged only when the first one was");
			done();
		}, 0);
	});

	QUnit.test("saving a mileage change refreshes the saved row and rate without an error", function (assert) {
		var done = assert.async();
		var oOldUpdateMileage = ExpenseService.updateMileage;
		var oOldMileage = ExpenseService.mileage;
		var iDecorations = 0;
		var aErrors = [];
		var oClaim = { ID: "claim-save", country: "UK", mileageClaims: [{ ID: "mileage-save", vehicleType: "OWN_CAR_VAN", milesCount: 100, ratePending: true }] };
		var oController = Object.create(ExpensesController.prototype);
		oController._pWrites = Promise.resolve();
		oController._mPendingChanges = { "mileage:mileage-save": { kind: "mileage", id: "mileage-save", fields: { vehicleType: "OWN_CAR_VAN" } } };
		oController._model = function () { return { getProperty: function () { return oClaim; } }; };
		oController._viewModel = function () { return { setProperty: function () {} }; };
		oController._text = function (sKey) { return sKey; };
		oController._decorate = function () { iDecorations += 1; };
		oController._showError = function (oError) { aErrors.push(oError); };
		ExpenseService.updateMileage = function () { return Promise.resolve(); };
		ExpenseService.mileage = function () { return Promise.resolve({ ID: "mileage-save", ratePerMile: 0.55, totalAmount: 55 }); };

		oController._flushChanges().then(function () {
			ExpenseService.updateMileage = oOldUpdateMileage;
			ExpenseService.mileage = oOldMileage;
			assert.deepEqual(aErrors.map(String), [], "the save callback runs on the controller, so no error is shown");
			assert.strictEqual(oClaim.mileageClaims[0].ratePerMile, 0.55, "the server's rate replaces the pending rate");
			assert.strictEqual(oClaim.mileageClaims[0].ratePending, false, "the row is no longer waiting for the server");
			assert.strictEqual(iDecorations, 1, "the claim is decorated again with the saved row");
			done();
		});
	});

	QUnit.test("the Expenses views show no stacked policy guidance boxes", function (assert) {
		var aViews = ["Expenses", "MobileExpenses"];
		return Promise.all(aViews.map(function (sView) {
			return fetch(sap.ui.require.toUrl("bsx/hrx/hrx2026/view/" + sView + ".view.xml")).then(function (oResponse) {
				return oResponse.text();
			}).then(function (sXml) {
				assert.ok(sXml.indexOf("<mvc:View") >= 0, sView + " view was read");
				assert.notOk(/<MessageStrip[^\n]*policyGuidance/.test(sXml), sView + " has no information strip bound to the policy guidance");
			});
		}));
	});

	QUnit.test("picking an expense type through the handler preselects its default tax", function (assert) {
		var oItem = { ID: "item-1", expenseType_code: null, vatType: null, receiptAttached: true };
		var aChanges = [];
		var oClaim = { country: "UK", taxTypes: [{ code: "STD" }, { code: "ZR" }, { code: "EX" }, { code: "NV" }] };
		var oController = Object.create(ExpensesController.prototype);
		oController._mTaxDefaults = { "UK|FLIGHT": "ZR", "UK|HOTEL": "STD" };
		oController._itemOf = function () { return oItem; };
		oController._model = function () { return { getProperty: function () { return oClaim; } }; };
		oController._changed = function (sKind, sId, oFields) { aChanges.push(oFields); };
		oController._decorate = function () {
			if (oItem.typeBeforeChange === undefined) { oItem.typeBeforeChange = oItem.expenseType_code; }
		};
		oController._decorate();

		// The select writes the new type into the line before the handler runs
		var fnPick = function (sType, sField, sValue) {
			oItem.expenseType_code = sType;
			oController.onItemFieldChange({ getSource: function () {
				return { data: function () { return sField; }, isA: function () { return true; }, getSelectedKey: function () { return sValue; } };
			} });
		};

		fnPick("FLIGHT", "expenseType_code", "FLIGHT");
		assert.strictEqual(oItem.vatType, "ZR", "an empty tax type takes the Flight default");
		assert.deepEqual(aChanges[0], { expenseType_code: "FLIGHT", vatType: "ZR" }, "the default is saved with the type");

		fnPick("HOTEL", "expenseType_code", "HOTEL");
		assert.strictEqual(oItem.vatType, "STD", "changing to Hotel moves to its default");

		oItem.expenseType_code = "HOTEL";
		oController.onItemFieldChange({ getSource: function () {
			return { data: function () { return "vatType"; }, isA: function () { return true; }, getSelectedKey: function () { return "EX"; } };
		} });
		fnPick("FLIGHT", "expenseType_code", "FLIGHT");
		assert.strictEqual(oItem.vatType, "EX", "a tax type picked by hand is never overwritten");
	});

	QUnit.test("a new line starts on No VAT until it has a receipt, then follows its category and Bought in unless a tax type is picked", function (assert) {
		var done = assert.async();
		var fnOldAddItem = ExpenseService.addItem;
		var oPosted;
		var oClaim = { ID: "claim-1", country: "UK", trips: [], items: [], taxTypes: [{ code: "STD" }, { code: "ZR" }, { code: "EX" }, { code: "NV" }] };
		var oController = Object.create(ExpensesController.prototype);
		oController._mTaxDefaults = { "UK|FLIGHT": "ZR", "UK|HOTEL": "STD" };
		oController._model = function () { return { getProperty: function (sPath) { return sPath === "/claim" ? oClaim : "UK"; } }; };
		oController._queueWrite = function (fnWrite) { return fnWrite(); };
		oController._decorate = function () {};
		oController._changed = function () {};
		oController._itemOf = function () { return oClaim.items[0]; };
		oController.getView = function () { return { getDomRef: function () { return null; } }; };
		ExpenseService.addItem = function (sClaimId, oItem) {
			oPosted = oItem;
			return Promise.resolve(Object.assign({ ID: "item-1", expenseType_code: null }, oItem));
		};

		oController.onAddItem();
		setTimeout(function () {
			ExpenseService.addItem = fnOldAddItem;
			var oItem = oClaim.items[0];
			assert.strictEqual(oPosted.trip_ID, null, "the new line starts on No trip assigned");
			assert.strictEqual(oClaim.trips.length, 0, "and no empty trip is created for it");
			assert.strictEqual(oPosted.vatType, "NV", "the new line has no receipt, so it is saved as No VAT");
			assert.strictEqual(oItem.vatType, "NV", "and shows it in the model");

			var fnPick = function (sField, sValue) {
				oItem[sField] = sValue;
				oController.onItemFieldChange({ getSource: function () {
					return { data: function () { return sField; }, isA: function () { return true; }, getSelectedKey: function () { return sValue; } };
				} });
			};
			oItem.typeBeforeChange = oItem.expenseType_code;
			fnPick("expenseType_code", "CAR_HIRE");
			assert.strictEqual(oItem.vatType, "NV", "a type change keeps No VAT while there is no receipt");

			// A receipt arrives: the line leaves No VAT for its category's tax type
			var fnOldPut = ExpenseService.putReceipt;
			ExpenseService.putReceipt = function () { return Promise.resolve(); };
			oController._viewModel = function () { return { setProperty: function () {} }; };
			oController._text = function (sKey) { return sKey; };
			oController._showError = function (oError) { assert.ok(false, String(oError)); };
			oItem.notes = null;
			oController._attachReceipt(oItem, { name: "taxi.jpg" });
			setTimeout(function () {
				ExpenseService.putReceipt = fnOldPut;
				assert.strictEqual(oItem.vatType, "STD", "with a receipt the line takes the tax type worked out for it");

				oController.onBoughtInChange({ getSource: function () { return { getSelectedKey: function () { return "OUTSIDE_UK"; } }; } });
				assert.strictEqual(oItem.boughtOutsideUK, true, "Bought in is written to the line");
				assert.strictEqual(oItem.vatType, "EX", "outside the UK the line is Exempt");

				fnPick("vatType", "ZR");
				oController.onBoughtInChange({ getSource: function () { return { getSelectedKey: function () { return "UK"; } }; } });
				assert.strictEqual(oItem.vatType, "ZR", "a hand pick is not overwritten by Bought in");
				done();
			}, 0);
		}, 0);
	});

	QUnit.test("a mileage control without a field name is not written as the property null", function (assert) {
		var aChanges = [];
		var oController = Object.create(ExpensesController.prototype);
		oController._changed = function (sKind, sId, oChanges) { aChanges.push(oChanges); };
		oController._decorate = function () {};
		oController._model = function () { return { getProperty: function () { return "UK"; } }; };
		var oControl = {
			getBindingContext: function () { return { getObject: function () { return { ID: "mileage-1" }; } }; },
			data: function () { return null; },
			isA: function () { return false; },
			getValue: function () { return "50"; }
		};

		oController.onMileageFieldChange({ getSource: function () { return oControl; } });

		assert.deepEqual(aChanges, [], "nothing is queued for a PATCH");
	});

	QUnit.test("receipt OCR creates the parsed line, on no trip, after the reading completes", function (assert) {
		var done = assert.async();
		var oOldReadReceipt = ExpenseService.readReceipt;
		var oOldAddTrip = ExpenseService.addTrip;
		var oOldAddItem = ExpenseService.addItem;
		var oOldPutReceipt = ExpenseService.putReceipt;
		var oOldWarning = MessageBox.warning;
		var bTripCreated = false;
		var oCreatedLine = null;
		var bItemCreated = false;
		var bReceiptAttached = false;
		var bWarned = false;
		var iTimeout;
		var fnComplete;
		var oClaim = { ID: "claim-ocr", country: "UK", currency: "GBP", trips: [], items: [] };
		var oController = Object.create(ExpensesController.prototype);
		oController._pWrites = Promise.resolve();
		oController._model = function () {
			return { getProperty: function () { return oClaim; } };
		};
		oController._decorate = function () {
			if (oClaim.items.length && !oClaim.items.some(function (oItem) { return oItem.reading; })) {
				fnComplete();
			}
		};
		oController._text = function (sKey) { return sKey; };
		ExpenseService.readReceipt = function () {
			return Promise.resolve({ vendor: "Example Cafe", expenseDate: "2026-12-07", grossAmount: 12.5, confidence: 0.9 });
		};
		ExpenseService.addTrip = function () {
			bTripCreated = true;
			return Promise.resolve({ ID: "trip-ocr", reason: "", startDate: null, endDate: null, rechargeable: false });
		};
		ExpenseService.addItem = function (sClaimId, oItem) {
			bItemCreated = true;
			oCreatedLine = oItem;
			return Promise.resolve(Object.assign({ ID: "item-ocr" }, oItem));
		};
		ExpenseService.putReceipt = function () {
			bReceiptAttached = true;
			return Promise.resolve();
		};
		MessageBox.warning = function () { bWarned = true; };

		var pFinished = new Promise(function (resolve) { fnComplete = resolve; });
		var oFile = new File(["safe test receipt"], "receipt.pdf", { type: "application/pdf" });
		oController._readReceipts([oFile]);
		Promise.race([
			pFinished.then(function () { return true; }),
			new Promise(function (resolve) { iTimeout = setTimeout(function () { resolve(false); }, 1000); })
		]).then(function (bFinished) {
			clearTimeout(iTimeout);
			ExpenseService.readReceipt = oOldReadReceipt;
			ExpenseService.addTrip = oOldAddTrip;
			ExpenseService.addItem = oOldAddItem;
			ExpenseService.putReceipt = oOldPutReceipt;
			MessageBox.warning = oOldWarning;
			assert.ok(bFinished, "the placeholder is replaced after the OCR result is saved");
			assert.notOk(bTripCreated, "no empty trip is created for the scanned line");
			assert.strictEqual(oCreatedLine && oCreatedLine.trip_ID, null, "the scanned line starts on No trip assigned");
			assert.ok(bItemCreated, "the parsed receipt line is created");
			assert.ok(bReceiptAttached, "the receipt is attached to the created line");
			assert.notOk(bWarned, "no receipt error is shown");
			assert.strictEqual(oClaim.items[0] && oClaim.items[0].merchant, "Example Cafe", "the OCR result is visible on the line");
			done();
		});
	});
});
