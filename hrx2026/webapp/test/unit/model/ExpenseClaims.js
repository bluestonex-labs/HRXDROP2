/*global QUnit*/

sap.ui.define([
	"bsx/hrx/hrx2026/model/ExpenseClaims"
], function (ExpenseClaims) {
	"use strict";

	var BUNDLE = {
		getText: function (sKey) {
			return sKey;
		}
	};

	function mealItem(sId, sDate, fGross) {
		return { ID: sId, expenseType_code: "FOOD", expenseDate: sDate, grossAmount: fGross, reasonForTrip: "Team lunch" };
	}

	function limitRows(oItem, aItems) {
		var oContext = {
			items: aItems,
			policy: { mealDailyLimit: 40 },
			types: { FOOD: { description: "Meals" } },
			currency: "GBP",
			bundle: BUNDLE
		};
		return ExpenseClaims.itemChecks(oItem, oContext).checks.filter(function (oCheck) {
			return oCheck.label === "exCheckOverMealLimit" || oCheck.label === "exCheckWithinMealLimit";
		});
	}

	QUnit.module("ExpenseClaims: read receipt");

	QUnit.test("receipt merchant is stored and can be used as the line title", function (assert) {
		var aLines = ExpenseClaims.linesFromReading({
			vendor: "Cafe North", expenseDate: "2026-12-03", grossAmount: 12.5, matchedType: "FOOD", lineItems: []
		}, "GBP", false);

		assert.strictEqual(aLines[0].merchant, "Cafe North", "merchant name is retained on the item");
	});

	QUnit.test("line description is optional unless a policy warning asks for it", function (assert) {
		var oItem = { ID: "missing-description", expenseDate: "2026-12-03", expenseType_code: "FOOD", grossAmount: 45 };
		assert.deepEqual(ExpenseClaims.missingItemFields(oItem), [], "description is not a required line field");
		var oContext = { items: [oItem], policy: { mealDailyLimit: 40 }, types: { FOOD: { description: "Meals" } }, currency: "GBP", bundle: BUNDLE };
		var oLimitCheck = ExpenseClaims.itemChecks(oItem, oContext).checks[0];
		assert.strictEqual(oLimitCheck.fix, "reason", "an over-limit warning still asks for a description");
	});

	QUnit.test("trip headers with missing required fields count as not ready", function (assert) {
		var oReady = ExpenseClaims.readiness({ claimPeriod: "2026-12-03", items: [], mileageClaims: [], trips: [{ ID: "trip-1" }] }, {
			items: [], policy: {}, types: {}, currency: "GBP", bundle: BUNDLE
		});
		assert.strictEqual(oReady.toFix, 1, "one incomplete trip is counted");
		assert.strictEqual(oReady.firstToFix, "trip:trip-1", "the first required trip field is focused");
	});

	QUnit.test("an expense outside its selected trip dates is the next line to fix", function (assert) {
		var oItem = mealItem("hotel", "2026-11-24", 95);
		oItem.trip_ID = "trip-1";
		var oTrip = { ID: "trip-1", reason: "Manchester Meetup", startDate: "2026-12-10", endDate: "2026-12-18" };
		var oReady = ExpenseClaims.readiness({ claimPeriod: "2026-12", items: [oItem], mileageClaims: [], trips: [oTrip] }, {
			items: [oItem], policy: {}, types: { FOOD: { description: "Meals" } }, currency: "GBP", bundle: BUNDLE
		});

		assert.strictEqual(oReady.toFix, 1, "the trip date mismatch is counted as one line to fix");
		assert.strictEqual(oReady.firstToFix, "hotel", "Show next can focus the affected line");
	});

	QUnit.module("ExpenseClaims: date order");

	QUnit.test("new mileage shows a placeholder instead of null miles", function (assert) {
		assert.strictEqual(ExpenseClaims.mileageCountText(null), "—", "an empty service value is shown as a dash");
		assert.strictEqual(ExpenseClaims.mileageCountText(undefined), "—", "an omitted service value is shown as a dash");
		assert.strictEqual(ExpenseClaims.mileageCountText(0), "0", "a numeric zero is preserved");
		assert.strictEqual(ExpenseClaims.mileageCountText(12.5), "12.5", "entered miles are preserved");
	});

	QUnit.test("rows sort by date ascending and undated rows stay last", function (assert) {
		var aRows = [
			{ ID: "late", expenseDate: "2026-12-03" },
			{ ID: "empty", expenseDate: null },
			{ ID: "early", expenseDate: "2026-12-01" },
			{ ID: "same-day", expenseDate: "2026-12-01" }
		];
		var aSorted = ExpenseClaims.sortRowsByDate(aRows, "expenseDate");

		assert.deepEqual(aSorted.map(function (oRow) { return oRow.ID; }), ["early", "same-day", "late", "empty"]);
		assert.strictEqual(aRows[0].ID, "late", "the original array is unchanged");
	});

	QUnit.test("rows sort newest first without moving undated rows ahead of dated rows", function (assert) {
		var aRows = [
			{ ID: "early", expenseDate: "2026-12-01" },
			{ ID: "empty", expenseDate: null },
			{ ID: "late", expenseDate: "2026-12-03" }
		];

		assert.deepEqual(ExpenseClaims.sortRowsByDate(aRows, "expenseDate", true).map(function (oRow) { return oRow.ID; }), ["late", "early", "empty"]);
		assert.deepEqual(aRows.map(function (oRow) { return oRow.ID; }), ["early", "empty", "late"], "sorting leaves the claim's source array untouched");
	});

	QUnit.test("trip groups keep their order and sort each group newest first", function (assert) {
		var aTrips = [{ ID: "trip-1", title: "Trip one" }, { ID: "trip-2", title: "Trip two" }];
		var aRows = [
			{ ID: "early", trip_ID: "trip-1", expenseDate: "2026-12-01" },
			{ ID: "other-trip", trip_ID: "trip-2", expenseDate: "2026-12-04" },
			{ ID: "late", trip_ID: "trip-1", expenseDate: "2026-12-03" },
			{ ID: "unassigned", expenseDate: "2026-12-02" }
		];

		var aGrouped = ExpenseClaims.groupRowsByTrip(aRows, aTrips, "expenseDate", "Unassigned", true);
		assert.deepEqual(aGrouped.map(function (oRow) { return oRow.ID; }), ["late", "early", "other-trip", "unassigned"]);
		assert.deepEqual(aGrouped.filter(function (oRow) { return oRow.groupFirst; }).map(function (oRow) { return oRow.groupTitle; }), ["Trip one", "Trip two", "Unassigned"]);
	});

	QUnit.test("mileage rows sort by trip date with undated rows last", function (assert) {
		var aRows = [{ ID: "later", tripDate: "2026-12-02" }, { ID: "new", tripDate: "" }, { ID: "earlier", tripDate: "2026-12-01" }];

		assert.deepEqual(ExpenseClaims.sortRowsByDate(aRows, "tripDate").map(function (oRow) { return oRow.ID; }), ["earlier", "later", "new"]);
	});

	QUnit.test("a home-currency receipt becomes one line that carries the printed VAT", function (assert) {
		var aLines = ExpenseClaims.linesFromReading({
			expenseDate: "2026-12-01", vendor: "Cafe", grossAmount: 53.5, vatAmount: 8.92, matchedType: "FOOD",
			confidence: 0.91, lineItems: []
		}, "GBP", false);

		assert.strictEqual(aLines.length, 1, "one line");
		assert.strictEqual(aLines[0].grossAmount, 53.5, "the receipt total");
		assert.strictEqual(aLines[0].vatAmount, 8.92, "the printed VAT is sent to the service");
	});

	QUnit.test("a foreign receipt, or a receipt without a VAT figure, sends no VAT", function (assert) {
		var aForeign = ExpenseClaims.linesFromReading({
			expenseDate: "2026-12-01", vendor: "Cafe", isForeign: true, currency: "EUR", fxRate: 0.85,
			grossAmount: 20, homeAmount: 17, vatAmount: 3, matchedType: "FOOD", lineItems: []
		}, "GBP", false);
		var aNoVat = ExpenseClaims.linesFromReading({
			expenseDate: "2026-12-01", vendor: "Cafe", grossAmount: 12, vatAmount: null, matchedType: "FOOD", lineItems: []
		}, "GBP", false);

		assert.strictEqual(aForeign[0].vatAmount, null, "foreign receipt");
		assert.strictEqual(aNoVat[0].vatAmount, null, "no figure read");
	});

	QUnit.module("ExpenseClaims: daily limit");

	QUnit.test("an overspent day is flagged on its first line only", function (assert) {
		var aItems = [mealItem("a", "2026-12-01", 20), mealItem("b", "2026-12-01", 20), mealItem("c", "2026-12-01", 13.5)];

		assert.deepEqual(limitRows(aItems[0], aItems).map(function (oRow) { return oRow.label; }), ["exCheckOverMealLimit"], "first line");
		assert.strictEqual(limitRows(aItems[1], aItems).length, 0, "second line: no row");
		assert.strictEqual(limitRows(aItems[2], aItems).length, 0, "third line: no row");
	});

	QUnit.test("a day within the limit shows the neutral row on every line", function (assert) {
		var aItems = [mealItem("a", "2026-12-01", 10), mealItem("b", "2026-12-01", 10), mealItem("c", "2026-12-02", 45)];

		assert.deepEqual(limitRows(aItems[0], aItems).map(function (oRow) { return oRow.label; }), ["exCheckWithinMealLimit"], "line of a day within the limit");
		assert.deepEqual(limitRows(aItems[1], aItems).map(function (oRow) { return oRow.label; }), ["exCheckWithinMealLimit"], "second line of that day");
		assert.deepEqual(limitRows(aItems[2], aItems).map(function (oRow) { return oRow.label; }), ["exCheckOverMealLimit"], "another day, over the limit on its own first line");
	});

	QUnit.module("ExpenseClaims: lines under their trips");

	QUnit.test("rows follow the claim's trips, oldest first, rows without a trip last", function (assert) {
		var aTrips = [
			{ ID: "t1", title: "Client workshop", groupSub: "1 Dec 2026 – 2 Dec 2026 · Rechargeable · P-104" },
			{ ID: "t2", title: "Team offsite", groupSub: "3 Dec 2026 – 4 Dec 2026" }
		];
		var aRows = [
			{ ID: "parking", expenseDate: "2026-12-05", trip_ID: null },
			{ ID: "meal", expenseDate: "2026-12-03", trip_ID: "t2" },
			{ ID: "hotel", expenseDate: "2026-12-02", trip_ID: "t1" },
			{ ID: "train", expenseDate: "2026-12-01", trip_ID: "t1" },
			{ ID: "gone", expenseDate: "2026-12-01", trip_ID: "deleted-trip" },
			{ ID: "new", expenseDate: null, trip_ID: "t1" }
		];

		var aGrouped = ExpenseClaims.groupRowsByTrip(aRows, aTrips, "expenseDate", "Unassigned");

		assert.deepEqual(aGrouped.map(function (oRow) { return oRow.ID; }),
			["train", "hotel", "new", "meal", "gone", "parking"], "trip order, then date, undated last within the trip");
		assert.deepEqual(aGrouped.map(function (oRow) { return oRow.groupFirst; }),
			[true, false, false, true, true, false], "a header above the first row of each group");
		assert.deepEqual(aGrouped.filter(function (oRow) { return oRow.groupFirst; }).map(function (oRow) {
			return [oRow.groupKey, oRow.groupTitle, oRow.groupSub];
		}), [
			["000", "Client workshop", "1 Dec 2026 – 2 Dec 2026 · Rechargeable · P-104"],
			["001", "Team offsite", "3 Dec 2026 – 4 Dec 2026"],
			["999", "Unassigned", ""]
		], "each group's header");
	});
});
