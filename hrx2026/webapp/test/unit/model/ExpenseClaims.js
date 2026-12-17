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
		var oReady = ExpenseClaims.readiness({ claimPeriod: "2026-12-03", items: [], mileageClaims: [], trips: [{ ID: "trip-1", reason: "Leeds" }] }, {
			items: [], policy: {}, types: {}, currency: "GBP", bundle: BUNDLE
		});
		assert.strictEqual(oReady.toFix, 1, "one incomplete trip is counted");
		assert.strictEqual(oReady.firstToFix, "trip:trip-1", "the first required trip field is focused");
	});

	QUnit.test("the claim period is the earliest trip start date, else the earliest line date, and never blocks the claim", function (assert) {
		var aTrips = [
			{ ID: "trip-2", reason: "Leeds", startDate: "2026-12-10", endDate: "2026-12-12" },
			{ ID: "trip-1", reason: "York", startDate: "2026-12-03", endDate: "2026-12-05" },
			{ ID: "trip-3", reason: "", startDate: null, endDate: null }
		];
		var oClaim = { trips: aTrips, items: [{ expenseDate: "2026-11-20" }], mileageClaims: [] };
		assert.strictEqual(ExpenseClaims.claimPeriodOf(oClaim), "2026-12-03", "the earliest start date of two dated trips, whatever the lines say");
		aTrips[1].startDate = "2026-12-01";
		assert.strictEqual(ExpenseClaims.claimPeriodOf(oClaim), "2026-12-01", "changing a start date moves the period");

		var oNoTripDates = { trips: [{ ID: "trip-3", startDate: null }], items: [{ expenseDate: "2026-12-09" }, { expenseDate: null }], mileageClaims: [{ tripDate: "2026-12-07" }] };
		assert.strictEqual(ExpenseClaims.claimPeriodOf(oNoTripDates), "2026-12-07", "no trip start date: the earliest expense or mileage date");
		assert.strictEqual(ExpenseClaims.claimPeriodOf({ trips: [], items: [], mileageClaims: [] }), "", "nothing dated yet, no period");

		var oReady = ExpenseClaims.readiness({ items: [], mileageClaims: [], trips: [aTrips[1]] }, {
			items: [], policy: {}, types: {}, currency: "GBP", bundle: BUNDLE
		});
		assert.strictEqual(oReady.toFix, 0, "a claim without a claimPeriod of its own is not held back");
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

	QUnit.test("a line with no trip assigned is valid and does not count as a line to fix", function (assert) {
		var oItem = mealItem("no-trip", "2026-11-24", 95);
		var oMileage = { ID: "m-1", tripDate: "2026-11-24", destination: "Leeds", reasonForTrip: "Client visit", milesCount: 10, vehicleType: "OWN_CAR_VAN" };
		var oReady = ExpenseClaims.readiness({ claimPeriod: "2026-12", items: [oItem], mileageClaims: [oMileage], trips: [] }, {
			items: [oItem], policy: {}, types: { FOOD: { description: "Meals" } }, currency: "GBP", bundle: BUNDLE
		});
		assert.strictEqual(oReady.toFix, 0, "an expense line and a mileage line with no trip are nothing to fix");
		assert.strictEqual(ExpenseClaims.tripProblem(undefined, "2026-11-24"), "", "no trip is not a problem");
		assert.strictEqual(ExpenseClaims.tripProblem(undefined, ""), "", "no trip and no date is not a trip problem");
	});

	QUnit.test("an untouched empty trip counts for nothing, a trip with anything filled in or a line on it is still checked", function (assert) {
		var oLine = mealItem("line-1", "2026-11-24", 95);
		var oContext = { items: [oLine], policy: {}, types: { FOOD: { description: "Meals" } }, currency: "GBP", bundle: BUNDLE };
		var fnReady = function (aTrips, aItems) {
			return ExpenseClaims.readiness({ claimPeriod: "2026-12", items: aItems, mileageClaims: [], trips: aTrips }, oContext);
		};
		var oEmpty = { ID: "trip-1", reason: "", startDate: null, endDate: null, rechargeable: false, projectCode: "", projectName: "" };

		assert.strictEqual(fnReady([oEmpty], []).toFix, 0, "an empty trip with no lines is not a line to fix");
		assert.strictEqual(fnReady([oEmpty], [oLine]).toFix, 0, "and does not block a claim whose lines have no trip");
		assert.strictEqual(ExpenseClaims.isUntouchedTrip(oEmpty, [oLine], []), true, "the trip is untouched");

		assert.strictEqual(fnReady([Object.assign({}, oEmpty, { reason: "Leeds" })], []).toFix, 1, "a trip with only a reason is still incomplete");
		assert.strictEqual(fnReady([Object.assign({}, oEmpty, { rechargeable: true })], []).toFix, 1, "a rechargeable trip is still incomplete");

		var oOnTrip = Object.assign({}, oLine, { trip_ID: "trip-1" });
		assert.strictEqual(fnReady([oEmpty], [oOnTrip]).toFix, 2, "a trip with a line on it is checked: its blank fields and the line's date");
	});

	QUnit.test("a chosen trip is still checked against the line date", function (assert) {
		var oTrip = { ID: "trip-1", startDate: "2026-12-10", endDate: "2026-12-18" };
		assert.strictEqual(ExpenseClaims.tripProblem(oTrip, "2026-12-12"), "", "date inside the trip is fine");
		assert.strictEqual(ExpenseClaims.tripProblem(oTrip, "2026-11-24"), "outside", "date before the trip is flagged");
		assert.strictEqual(ExpenseClaims.tripProblem(oTrip, "2026-12-19"), "outside", "date after the trip is flagged");
		assert.strictEqual(ExpenseClaims.tripProblem(oTrip, ""), "lineDate", "a line without a date cannot be checked");
		assert.strictEqual(ExpenseClaims.tripProblem({ ID: "t" }, "2026-12-12"), "tripDates", "a trip without dates is flagged");
	});

	QUnit.test("a mileage line outside its selected trip dates is still the next line to fix", function (assert) {
		var oTrip = { ID: "trip-1", reason: "Manchester Meetup", startDate: "2026-12-10", endDate: "2026-12-18" };
		var oMileage = { ID: "m-2", trip_ID: "trip-1", tripDate: "2026-11-24", destination: "Leeds", reasonForTrip: "Client visit", milesCount: 10, vehicleType: "OWN_CAR_VAN" };
		var oReady = ExpenseClaims.readiness({ claimPeriod: "2026-12", items: [], mileageClaims: [oMileage], trips: [oTrip] }, {
			items: [], policy: {}, types: {}, currency: "GBP", bundle: BUNDLE
		});
		assert.strictEqual(oReady.firstToFix, "m-2", "the mileage line outside the trip is flagged");
	});

	QUnit.module("ExpenseClaims: date order");

	QUnit.test("new mileage shows a placeholder instead of null miles", function (assert) {
		assert.strictEqual(ExpenseClaims.mileageCountText(null), "—", "an empty service value is shown as a dash");
		assert.strictEqual(ExpenseClaims.mileageCountText(undefined), "—", "an omitted service value is shown as a dash");
		assert.strictEqual(ExpenseClaims.mileageCountText(0), "0", "a numeric zero is preserved");
		assert.strictEqual(ExpenseClaims.mileageCountText(12.5), "12.5", "entered miles are preserved");
		var oGuidance = { mileageEffectiveFrom: "2026-04-06", mileageEffectiveTo: "2027-04-05" };
		assert.ok(ExpenseClaims.missingMileageFields({ tripDate: "2026-08-01", vehicleType: "" }, "UK", oGuidance).includes("vehicle"), "a new UK policy-year line asks for an explicit vehicle type");
		assert.ok(ExpenseClaims.missingMileageFields({ tripDate: "2026-08-01", vehicleType: "LEGACY_UNKNOWN" }, "UK", oGuidance).includes("vehicle"), "unknown history is not treated as own car/van");
		assert.notOk(ExpenseClaims.missingMileageFields({ tripDate: "2026-08-01", vehicleType: "MOTORCYCLE" }, "UK", oGuidance).includes("vehicle"), "a supported vehicle type satisfies the field");
		assert.notOk(ExpenseClaims.missingMileageFields({ tripDate: "2026-08-01", vehicleType: "" }, "IN", oGuidance).includes("vehicle"), "the UK field rule does not block other countries");
	});

	QUnit.test("own-car segments use an unverified declaration and split at 10,000 miles", function (assert) {
		var oGuidance = {
			mileageEffectiveFrom: "2026-04-06", mileageEffectiveTo: "2027-04-05", carVanFirstBandMiles: 10000,
			carVanFirstRate: 0.55, carVanLaterRate: 0.25,
			carVanAutomaticBandAvailable: false
		};
		var oLine = {
			ID: "car-1", tripDate: "2026-08-01", destination: "Test", reasonForTrip: "Meeting", milesCount: 1500,
			vehicleType: "OWN_CAR_VAN", isFirstCarVanSegment: true, annualBusinessMilesBeforeSegment: 9000,
			ratePerMile: 0.55, mileageBandAcknowledged: true
		};
		assert.notOk(ExpenseClaims.missingMileageFields(oLine, "UK", oGuidance, [oLine]).includes("vehicle"), "own car is selectable without claiming Finance verified the band");
		assert.ok(ExpenseClaims.missingMileageFields(oLine, "UK", oGuidance, [oLine]).includes("mileageBandCrossing"), "a segment crossing the band boundary must be split");
		assert.strictEqual(ExpenseClaims.mileageSplitDetails(oLine, [oLine], oGuidance).firstMiles, 1000, "the split action can calculate miles remaining in the first band");
		assert.strictEqual(ExpenseClaims.mileageSplitDetails(oLine, [oLine], oGuidance).remainingMiles, 500, "the split action preserves the remainder at the later rate");
		assert.notOk(ExpenseClaims.mileageBandCrossesThreshold(oLine, [{
			ID: "car-1", tripDate: oLine.tripDate, vehicleType: oLine.vehicleType, milesCount: 1000,
			annualBusinessMilesBeforeSegment: 9000
		}], oGuidance), "ending exactly at the boundary is not a crossing");

		var oSplitFirst = Object.assign({}, oLine, { milesCount: 1000, annualBusinessMilesBeforeSegment: 9000 });
		var oSplitSecond = { ID: "car-2", tripDate: "2026-08-02", vehicleType: "OWN_CAR_VAN", milesCount: 250, annualBusinessMilesBeforeSegment: 10000, ratePerMile: 0.25, mileageBandAcknowledged: true };
		assert.notOk(ExpenseClaims.mileageBandCrossesThreshold(oSplitFirst, [oSplitFirst, oSplitSecond], oGuidance), "a segment ending exactly at 10,000 does not cross the band");
		assert.notOk(ExpenseClaims.mileageBandCrossesThreshold(oSplitSecond, [oSplitFirst, oSplitSecond], oGuidance), "the next segment starts at the new band");
		assert.strictEqual(ExpenseClaims.mileageRateForSegment(oSplitFirst, [oSplitFirst, oSplitSecond], oGuidance), 0.55, "the first split segment uses the lower-mileage rate");
		assert.strictEqual(ExpenseClaims.mileageRateForSegment(oSplitSecond, [oSplitFirst, oSplitSecond], oGuidance), 0.25, "the remainder uses the later rate");
		assert.ok(ExpenseClaims.missingMileageFields(Object.assign({}, oSplitSecond, { ratePerMile: 0.55 }), "UK", oGuidance, [oSplitFirst, oSplitSecond]).includes("mileageRateBand"), "the selected rate must match declared miles before the segment");

		oLine.mileageBandAcknowledged = false;
		assert.ok(ExpenseClaims.missingMileageFields(oLine, "UK", oGuidance, [oLine]).includes("mileageAcknowledgement"), "the claimant must acknowledge the unverified declaration");
		oLine.mileageBandAcknowledged = true;
		oLine.ratePerMile = 0.24;
		assert.ok(ExpenseClaims.missingMileageFields(oLine, "UK", oGuidance, [oLine]).includes("mileageRate"), "only the two published car/van rates are accepted");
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

	QUnit.test("a split claim keeps its row order after a reload, whatever order the service answers", function (assert) {
		var oGuidance = { mileageEffectiveFrom: "2026-04-06", mileageEffectiveTo: "2027-04-05", carVanFirstBandMiles: 10000, carVanFirstRate: 0.55, carVanLaterRate: 0.25 };
		var oFirst = { ID: "first", tripDate: "2026-12-08", trip_ID: "t", vehicleType: "OWN_CAR_VAN", milesCount: 10, annualBusinessMilesBeforeSegment: "9990.00", ratePerMile: "0.5500" };
		var oRemainder = { ID: "remainder", tripDate: "2026-12-08", trip_ID: "t", vehicleType: "OWN_CAR_VAN", milesCount: 40, annualBusinessMilesBeforeSegment: "10000.00", ratePerMile: "0.2500" };
		var aReloaded = [oRemainder, oFirst];
		var aTrips = [{ ID: "t" }];
		var fnIds = function (aRows) { return aRows.map(function (oRow) { return oRow.ID; }); };

		assert.deepEqual(fnIds(ExpenseClaims.sortRowsByDate(aReloaded, "tripDate")), ["first", "remainder"], "the row with fewer miles before it comes first");
		assert.deepEqual(fnIds(ExpenseClaims.groupRowsByTrip(aReloaded, aTrips, "tripDate", "none")), ["first", "remainder"], "also inside the trip group");
		assert.strictEqual(ExpenseClaims.mileageBeforeSegment(oFirst, aReloaded, oGuidance), 9990, "the 10 mile row starts at the declared 9,990");
		assert.strictEqual(ExpenseClaims.mileageRateForSegment(oFirst, aReloaded, oGuidance), 0.55, "55p is right for miles before 10,000");
		assert.strictEqual(ExpenseClaims.mileageRateForSegment(oRemainder, aReloaded, oGuidance), 0.25, "25p is right after 10,000");
		assert.strictEqual(ExpenseClaims.mileageSplitDetails(oFirst, aReloaded, oGuidance), null, "the two rows no longer cross 10,000 each");
	});

	QUnit.test("rows of one day without a saved declaration keep the order they came in", function (assert) {
		var aRows = [{ ID: "a", tripDate: "2026-12-08" }, { ID: "b", tripDate: "2026-12-08", annualBusinessMilesBeforeSegment: 100 }, { ID: "c", tripDate: "2026-12-08" }];

		assert.deepEqual(ExpenseClaims.sortRowsByDate(aRows, "tripDate").map(function (oRow) { return oRow.ID; }), ["b", "a", "c"]);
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

	QUnit.module("ExpenseClaims: travel policy guidance");

	QUnit.test("UK mileage and hotel notes are shown only for UK claims", function (assert) {
		var oBundle = {
			getText: function (sKey) { return sKey; }
		};
		var oUkGuidance = ExpenseClaims.policyGuidance("UK", oBundle);

		assert.strictEqual(oUkGuidance.mileage, "exMileagePolicyNote", "the mileage note comes from i18n");
		assert.strictEqual(oUkGuidance.hotel, "exHotelPolicyNote", "the hotel note comes from i18n");
		assert.strictEqual(ExpenseClaims.policyGuidance("IN", oBundle), null, "UK limits are not shown for India claims");
		assert.strictEqual(ExpenseClaims.policyGuidance("UK", null), null, "no note is built without the text bundle");
		var oPublished = ExpenseClaims.policyGuidance("UK", oBundle, {
			mileageEffectiveFrom: "2026-04-06", mileageEffectiveTo: "2027-04-05", carVanFirstBandMiles: 10000,
			carVanFirstRate: 0.55, carVanLaterRate: 0.25, motorcycleRate: 0.24, passengerRate: 0.05, bicycleRate: 0.20,
			bicycleEffectiveFrom: "2026-12-08", carVanAutomaticBandAvailable: false,
			carVanReconciliationAction: "Ask Finance", companyEvNote: "EV unsupported",
			hotelStatus: "Proposed", hotelPublishedOn: "2026-12-07", hotelCentralLondonLimit: 180,
			hotelMajorCityLimit: 130, hotelOtherUkLimit: 110, mileageHistoryNote: "history note",
			hotelExceptionNote: "exception note", overseasHotelNote: "overseas note"
		});
		assert.strictEqual(oPublished.mileage, "exMileagePolicyDynamic", "published rates use the service contract");
		assert.strictEqual(oPublished.hotel, "exHotelPolicyDynamic", "published hotel limits use the service contract");
		assert.strictEqual(oPublished.hotelException, "exception note", "the service hotel exception remains visible");
	});

	QUnit.test("the hotel entry gets one line with the three nightly limits", function (assert) {
		var oBundle = { getText: function (sKey, aArgs) { return sKey + (aArgs ? ":" + aArgs.join("|") : ""); } };
		var oPublished = ExpenseClaims.policyGuidance("UK", oBundle, {
			mileageEffectiveFrom: "2026-04-06", mileageEffectiveTo: "2027-04-05", carVanFirstBandMiles: 10000,
			carVanFirstRate: 0.55, carVanLaterRate: 0.25, hotelCentralLondonLimit: "180.00",
			hotelMajorCityLimit: 130, hotelOtherUkLimit: 110
		});

		assert.strictEqual(ExpenseClaims.policyGuidance("UK", oBundle).hotelLine, "exHotelPolicyLine:180|130|110", "fallback limits");
		assert.strictEqual(oPublished.hotelLine, "exHotelPolicyLine:180|130|110", "the published limits fill the line");
	});

	QUnit.test("a car/van line and the claim total include 5p per colleague carried", function (assert) {
		var fnTax = function () { return 0; };
		var oLine = { vehicleType: "OWN_CAR_VAN", milesCount: 100, ratePerMile: 0.55, passengerCount: 2 };
		var oClaim = { country: "UK", items: [], mileageClaims: [oLine], policyGuidance: { passengerRate: 0.05 } };

		assert.strictEqual(ExpenseClaims.mileageAmount(oLine, "UK", 0.05), 65, "100 miles, 2 passengers, 55p is 65.00");
		assert.strictEqual(ExpenseClaims.claimTotals(oClaim, fnTax).total, 65, "the claim total matches the line");
		assert.strictEqual(ExpenseClaims.mileageAmount(Object.assign({}, oLine, { milesCount: 101 }), "UK"), 65.65, "101 miles falls back to the 5p default rate");
		assert.strictEqual(ExpenseClaims.mileageAmount(Object.assign({}, oLine, { passengerCount: 0 }), "UK", 0.05), 55, "no passengers, no uplift");
		assert.strictEqual(ExpenseClaims.mileageAmount(Object.assign({}, oLine, { vehicleType: "MOTORCYCLE", ratePerMile: 0.24 }), "UK", 0.05), 24, "only car/van lines get the uplift");
		assert.strictEqual(ExpenseClaims.mileageAmount(oLine, "IN", 0.05), 55, "only UK claims get the uplift");
	});

	QUnit.test("a saved line shows the amount the service stored, a line waiting for the service is worked out", function (assert) {
		var oSaved = { vehicleType: "OWN_CAR_VAN", milesCount: 100, ratePerMile: 0.55, passengerCount: 2, totalAmount: "65.0000" };

		assert.strictEqual(ExpenseClaims.mileageAmount(oSaved, "UK", 0.05), 65, "the stored amount is used");
		assert.strictEqual(ExpenseClaims.mileageAmount(Object.assign({}, oSaved, { totalAmount: 12 }), "UK", 0.05), 12, "the service amount wins");
		assert.strictEqual(ExpenseClaims.mileageAmount(Object.assign({}, oSaved, { totalAmount: null }), "UK", 0.05), 65, "a draft row has no amount until Save");
		assert.strictEqual(ExpenseClaims.mileageAmount(Object.assign({}, oSaved, { ratePending: true, milesCount: 101, totalAmount: 65 }), "UK", 0.05), 65.65, "an edited line ignores the old stored amount");
	});

	QUnit.test("View receipt is offered only for a line with a stored file", function (assert) {
		assert.strictEqual(ExpenseClaims.hasReceiptFile({ receiptAttached: true, receiptMimeType: "image/jpeg", receiptFileName: "a.jpg" }), true, "file name and type stored");
		assert.strictEqual(ExpenseClaims.hasReceiptFile({ receiptAttached: true, receiptFileName: "a.jpg" }), true, "a file name is enough");
		assert.strictEqual(ExpenseClaims.hasReceiptFile({ receiptAttached: true, receiptMimeType: null, receiptFileName: null }), false, "marked attached, nothing stored: the service answers 204 and the tab stays blank");
		assert.strictEqual(ExpenseClaims.hasReceiptFile({ receiptAttached: true, receiptMimeType: "", receiptFileName: "" }), false, "empty strings count as nothing");
		assert.strictEqual(ExpenseClaims.hasReceiptFile({ receiptAttached: false, receiptFileName: "a.jpg" }), false, "not attached");
		assert.strictEqual(ExpenseClaims.hasReceiptFile({ fileName: "a.jpg" }), true, "a journey attachment with a file name");
	});

	QUnit.test("choosing an expense type preselects its default tax unless the user chose one", function (assert) {
		var mDefaults = { "UK|FLIGHT": "ZR", "UK|HOTEL": "STD", "UK|TAXI": "EX" };
		var change = function (oItem, sOldType) {
			return ExpenseClaims.taxAfterChange(Object.assign({ receiptAttached: true }, oItem), { expenseType_code: sOldType }, "UK", mDefaults);
		};

		assert.strictEqual(ExpenseClaims.defaultTaxOf(mDefaults, "UK", "FLIGHT"), "ZR", "the country's default");
		assert.strictEqual(ExpenseClaims.defaultTaxOf(mDefaults, "IN", "FLIGHT"), "", "none for another country");
		assert.strictEqual(change({ expenseType_code: "FLIGHT", vatType: "STD" }, ""), "ZR", "a new line takes the default");
		assert.strictEqual(change({ expenseType_code: "FLIGHT", vatType: null }, null), "ZR", "a line without tax takes the default");
		assert.strictEqual(change({ expenseType_code: "MEALS", vatType: "STD" }, "FLIGHT"), null, "a line that is not on the old default is left alone");
		assert.strictEqual(change({ expenseType_code: "MEALS", vatType: "ZR" }, "FLIGHT"), "STD", "a type without a default falls back to standard");
		assert.strictEqual(change({ expenseType_code: "TAXI", vatType: "ZR" }, "FLIGHT"), "EX", "moves from the old type's default to the new type's");
		assert.strictEqual(change({ expenseType_code: "FLIGHT", vatType: "EX" }, ""), null, "a tax type that is not the old default is kept");
		assert.strictEqual(change({ expenseType_code: "FLIGHT", vatType: "STD", vatTypeTouched: true }, ""), null, "a tax type the user changed is never overwritten");
		assert.strictEqual(change({ expenseType_code: "HOTEL", vatType: "ZR", originalCurrency: "EUR" }, "FLIGHT"), null, "a line paid abroad stays zero rated");
	});

	QUnit.test("a line without a tax type shows the one it is worked out with", function (assert) {
		var mDefaults = { "UK|FLIGHT": "ZR" };

		assert.strictEqual(ExpenseClaims.appliedTax({ receiptAttached: true, expenseType_code: "CAR_HIRE", vatType: null }, "UK", mDefaults), "STD", "no default: standard");
		assert.strictEqual(ExpenseClaims.appliedTax({ receiptAttached: true, expenseType_code: "FLIGHT", vatType: "" }, "UK", mDefaults), "ZR", "the type's default");
		assert.strictEqual(ExpenseClaims.appliedTax({ receiptAttached: true, expenseType_code: "FLIGHT", vatType: "EX" }, "UK", mDefaults), "EX", "its own tax type wins");
		assert.strictEqual(ExpenseClaims.appliedTax({ receiptAttached: true, expenseType_code: null, vatType: null }, "UK", mDefaults), "STD", "a blank new line with a receipt: standard");
	});

	QUnit.test("tax chain: no receipt is No VAT, outside the UK is Exempt, then the type default, then standard", function (assert) {
		var mDefaults = { "UK|TAXI": "STD", "UK|FLIGHT": "ZR" };
		var aCodes = ["STD", "ZR", "EX", "NV"];

		assert.strictEqual(ExpenseClaims.chainTax({ expenseType_code: "TAXI", receiptAttached: false }, "UK", mDefaults, aCodes), "NV", "no receipt: No VAT");
		assert.strictEqual(ExpenseClaims.chainTax({ expenseType_code: "TAXI", receiptAttached: false, boughtOutsideUK: true }, "UK", mDefaults, aCodes), "NV", "no receipt beats outside UK");
		assert.strictEqual(ExpenseClaims.chainTax({ expenseType_code: "TAXI", receiptAttached: true, boughtOutsideUK: true }, "UK", mDefaults, aCodes), "EX", "outside UK: Exempt");
		assert.strictEqual(ExpenseClaims.chainTax({ expenseType_code: "FLIGHT", receiptAttached: true, boughtOutsideUK: true }, "UK", mDefaults, aCodes), "EX", "outside UK beats the category default");
		assert.strictEqual(ExpenseClaims.chainTax({ expenseType_code: "FLIGHT", receiptAttached: true }, "UK", mDefaults, aCodes), "ZR", "category default");
		assert.strictEqual(ExpenseClaims.chainTax({ expenseType_code: "MEALS", receiptAttached: true }, "UK", mDefaults, aCodes), "STD", "standard");
		assert.strictEqual(ExpenseClaims.chainTax({ expenseType_code: "MEALS", receiptAttached: false }, "IN", {}, ["STD", "ZR"]), "STD", "a country without No VAT is not given it");
	});

	QUnit.test("UK taxi, France taxi, UK taxi in one claim give 20%, 0%, 20%", function (assert) {
		var mDefaults = { "UK|TAXI": "STD" };
		var aCodes = ["STD", "ZR", "EX", "NV"];
		var mRates = { STD: 0.2, ZR: 0, EX: 0, NV: 0 };
		var aTaxis = [
			{ expenseType_code: "TAXI", receiptAttached: true, grossAmount: 12, vatType: null },
			{ expenseType_code: "TAXI", receiptAttached: true, grossAmount: 12, vatType: null, boughtOutsideUK: true },
			{ expenseType_code: "TAXI", receiptAttached: true, grossAmount: 12, vatType: null }
		];
		var aRates = aTaxis.map(function (oItem) {
			return mRates[ExpenseClaims.appliedTax(oItem, "UK", mDefaults, aCodes)];
		});

		assert.deepEqual(aRates, [0.2, 0, 0.2], "only the line bought outside the UK is untaxed");
		var oTotals = ExpenseClaims.claimTotals({ items: aTaxis.map(function (oItem, i) { return Object.assign({}, oItem, { vatType: ExpenseClaims.appliedTax(oItem, "UK", mDefaults, aCodes) }); }), mileageClaims: [] }, function (sCode) { return mRates[sCode]; });
		assert.strictEqual(oTotals.tax, 4, "VAT is two of the three lines: 2 × (12 − 12 / 1.2)");
	});

	QUnit.test("Bought in and receipt changes move a line on the chain but never a hand-picked tax type", function (assert) {
		var mDefaults = { "UK|TAXI": "STD" };
		var aCodes = ["STD", "ZR", "EX", "NV"];
		var oNoReceipt = { expenseType_code: "TAXI", receiptAttached: false, vatType: "NV" };

		var oReceipt = Object.assign({}, oNoReceipt, { receiptAttached: true });
		assert.strictEqual(ExpenseClaims.taxAfterChange(oReceipt, { receiptAttached: false }, "UK", mDefaults, aCodes), "STD", "a receipt added switches No VAT back to the default");

		var oOutside = { expenseType_code: "TAXI", receiptAttached: true, boughtOutsideUK: true, vatType: "STD" };
		assert.strictEqual(ExpenseClaims.taxAfterChange(oOutside, { boughtOutsideUK: false }, "UK", mDefaults, aCodes), "EX", "outside UK switches the line to Exempt");
		var oBack = Object.assign({}, oOutside, { boughtOutsideUK: false, vatType: "EX" });
		assert.strictEqual(ExpenseClaims.taxAfterChange(oBack, { boughtOutsideUK: true }, "UK", mDefaults, aCodes), "STD", "back to UK returns to the default");

		var oPicked = Object.assign({}, oOutside, { vatType: "ZR", vatTypeTouched: true });
		assert.strictEqual(ExpenseClaims.taxAfterChange(oPicked, { boughtOutsideUK: false }, "UK", mDefaults, aCodes), null, "a hand-picked tax type survives Bought in");
		var oPickedNoReceipt = Object.assign({}, oReceipt, { vatType: "ZR", vatTypeTouched: true });
		assert.strictEqual(ExpenseClaims.taxAfterChange(oPickedNoReceipt, { receiptAttached: false }, "UK", mDefaults, aCodes), null, "a hand-picked tax type survives a receipt");
		var oSavedPick = Object.assign({}, oReceipt, { vatType: "ZR" });
		assert.strictEqual(ExpenseClaims.taxAfterChange(oSavedPick, { receiptAttached: false }, "UK", mDefaults, aCodes), null, "a saved tax type that is not the chain's answer stays");
		var oForeign = Object.assign({}, oOutside, { originalCurrency: "EUR", vatType: "ZR" });
		assert.strictEqual(ExpenseClaims.taxAfterChange(oForeign, { boughtOutsideUK: false }, "UK", mDefaults, aCodes), null, "a line paid in a foreign currency stays zero rated");
	});

	QUnit.test("a saved rate matches its selector key whatever format the service returns", function (assert) {
		var oBundle = { getText: function (sKey) { return sKey; } };
		var oPublished = ExpenseClaims.policyGuidance("UK", oBundle, {
			mileageEffectiveFrom: "2026-04-06", mileageEffectiveTo: "2027-04-05", carVanFirstBandMiles: 10000,
			carVanFirstRate: "0.5500", carVanLaterRate: 0.25
		});

		assert.strictEqual(ExpenseClaims.rateKey("0.5500"), "0.55", "a four-decimal text rate has no trailing zeros");
		assert.strictEqual(ExpenseClaims.rateKey(0.55), "0.55", "a number gives the same key");
		assert.strictEqual(ExpenseClaims.rateKey(null), "", "no rate selects the empty entry");
		assert.strictEqual(oPublished.carVanFirstRateKey, ExpenseClaims.rateKey("0.5500"), "the 55p entry matches a saved 0.5500");
		assert.strictEqual(oPublished.carVanLaterRateKey, ExpenseClaims.rateKey("0.2500"), "the 25p entry matches a saved 0.2500");
		assert.strictEqual(ExpenseClaims.policyGuidance("UK", oBundle).carVanFirstRateKey, "0.55", "the fallback guidance has the same keys");
	});

	QUnit.module("ExpenseClaims: lines under their trips");

	QUnit.test("claims are listed newest submitted first, claim number breaking a tie", function (assert) {
		var aSorted = ExpenseClaims.newestFirst([
			{ claimNumber: "INEXP2", submittedAt: "2026-07-17T09:00:00Z" },
			{ claimNumber: "UKEXP12", submittedAt: "2026-12-08T16:24:00Z" },
			{ claimNumber: "UKEXP13", submittedAt: "2026-12-08T16:24:00Z" },
			{ claimNumber: "UKEXP9", submittedAt: null },
			{ claimNumber: "UKEXP10", submittedAt: "2026-12-01T10:00:00Z" }
		]);
		assert.deepEqual(aSorted.map(function (oClaim) { return oClaim.claimNumber; }),
			["UKEXP13", "UKEXP12", "UKEXP10", "INEXP2", "UKEXP9"], "newest first, same time by claim number, no time last");
	});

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
