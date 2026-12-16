sap.ui.define([], function () {
	"use strict";

	/*
	 * What the Expenses pages work out about a claim, with no UI in it: status names,
	 * money, the tax split, the checks on each line and whether a claim is ready to
	 * submit. The checks mirror the expense service's own rules (srv/lib/validate.js
	 * in ExpenseService), so what the page asks for is what the service will insist on:
	 *  - blocking: required fields, no future dates, a receipt for every type that
	 *    requires one (ExpenseTypes.requiresReceipt)
	 *  - warnings only: a possible duplicate, meals or hotel over the daily limit in
	 *    the country's policy (the approver sees those)
	 * The service recalculates every amount when a claim is saved; the figures here are
	 * a preview while the claim is being typed.
	 */

	// The service's statuses: the i18n key of the name the design gives them, and the
	// colour of their pill
	var STATUS = {
		Draft: { textKey: "exStatusDraft", state: "None" },
		Submitted: { textKey: "exStatusSubmitted", state: "Information" },
		FirstApproved: { textKey: "exStatusFirstApproved", state: "Information" },
		Approved: { textKey: "exStatusApproved", state: "Success" },
		Returned: { textKey: "exStatusReturned", state: "Warning" },
		Rejected: { textKey: "exStatusRejected", state: "Error" }
	};

	var CURRENCY_OF_COUNTRY = { UK: "GBP", IN: "INR" };

	// The i18n key of each claim country's name
	var COUNTRY_NAME_KEYS = { UK: "exCountryUK", IN: "exCountryIN" };

	/**
	 * @param {string} sCountry the claim country, UK or IN
	 * @param {sap.base.i18n.ResourceBundle} oBundle the app's i18n resource bundle
	 * @returns {string} its name, e.g. United Kingdom; the code itself for any other country
	 */
	function countryName(sCountry, oBundle) {
		var sKey = COUNTRY_NAME_KEYS[sCountry];
		return sKey && oBundle ? oBundle.getText(sKey) : sCountry;
	}

	// The phone's pills are coloured by their own keys (css/pages/mobile.css hrxMbPill)
	var PILL_OF_STATE = { None: "neu", Information: "info", Success: "ok", Warning: "warn", Error: "crit" };
	var SYMBOL_OF_CURRENCY = { GBP: "£", INR: "₹", EUR: "€", USD: "$" };

	// A scan read with less confidence than this asks the employee to check it
	var LOW_CONFIDENCE = 0.8;

	// A line read from a banking app screenshot starts its notes with this, so the
	// page can say it is not a VAT receipt until a real receipt replaces it
	var SCREENSHOT_NOTE = "Bank screenshot";

	function isFromScreenshot(oItem) {
		return !!oItem && typeof oItem.notes === "string" && oItem.notes.indexOf(SCREENSHOT_NOTE) === 0;
	}

	// Rounds to 2 decimals the same way the service does (round2 in ExpenseService
	// srv/lib/calc.js), so the page and the saved claim agree to the penny
	function round2(fValue) {
		return parseFloat((Number(fValue) || 0).toFixed(2));
	}

	function isBlank(vValue) {
		return vValue === null || vValue === undefined || String(vValue).trim() === "";
	}

	function mileageCountText(vMiles) {
		return isBlank(vMiles) ? "—" : String(vMiles);
	}

	function todayIso() {
		var oToday = new Date();
		return oToday.getFullYear() + "-" + String(oToday.getMonth() + 1).padStart(2, "0") + "-" +
			String(oToday.getDate()).padStart(2, "0");
	}

	function earliestDate(aRows, sField) {
		var sEarliest = "";
		(aRows || []).forEach(function (oRow) {
			if (oRow[sField] && (!sEarliest || String(oRow[sField]).slice(0, 10) < sEarliest)) {
				sEarliest = String(oRow[sField]).slice(0, 10);
			}
		});
		return sEarliest;
	}

	/**
	 * The claim period is not typed in. It is the earliest trip start date; while no trip has
	 * one, the earliest line date (expense date or mileage trip date) stands in for it.
	 * @param {object} oClaim the claim with its trips, items and mileageClaims
	 * @returns {string} yyyy-mm-dd, or "" while there is nothing to take it from
	 */
	function claimPeriodOf(oClaim) {
		return earliestDate(oClaim.trips, "startDate") ||
			[earliestDate(oClaim.items, "expenseDate"), earliestDate(oClaim.mileageClaims, "tripDate")].filter(Boolean).sort()[0] || "";
	}

	/**
	 * Claims newest first: by submitted date and time, claim number (high to low) when two were
	 * submitted at the same moment. A claim without a submitted time goes last.
	 * @param {object[]} aClaims claims with submittedAt and claimNumber
	 * @returns {object[]} a new list, newest first
	 */
	function newestFirst(aClaims) {
		return (aClaims || []).slice().sort(function (oA, oB) {
			var iTimeA = oA.submittedAt ? new Date(oA.submittedAt).getTime() : -Infinity;
			var iTimeB = oB.submittedAt ? new Date(oB.submittedAt).getTime() : -Infinity;
			if (iTimeA !== iTimeB) {
				return iTimeA < iTimeB ? 1 : -1;
			}
			return String(oB.claimNumber || "").localeCompare(String(oA.claimNumber || ""), undefined, { numeric: true });
		});
	}

	function hasNumber(vValue) {
		return vValue !== null && vValue !== undefined && vValue !== "" && !isNaN(Number(vValue));
	}

	/**
	 * @param {object[]} aRows expense or mileage rows
	 * @param {string} sDateProperty the ISO date field used to sort
	 * @param {boolean} [bDescending] true to show newer dated rows first; undated rows remain last
	 * @returns {object[]} sorted rows with undated rows last and ties stable
	 */
	function sortRowsByDate(aRows, sDateProperty, bDescending) {
		return (aRows || []).map(function (oRow, iIndex) {
			return { row: oRow, index: iIndex, date: oRow[sDateProperty] ? String(oRow[sDateProperty]).slice(0, 10) : "" };
		}).sort(function (oA, oB) {
			if (!oA.date && oB.date) { return 1; }
			if (oA.date && !oB.date) { return -1; }
			if (oA.date !== oB.date) {
				var iDateOrder = oA.date.localeCompare(oB.date);
				return bDescending ? -iDateOrder : iDateOrder;
			}
			// Mileage rows on one day: the service stores no order, but each row stores its
			// miles before it, so a reload shows them in the order they were claimed
			var bMilesA = hasNumber(oA.row.annualBusinessMilesBeforeSegment);
			var bMilesB = hasNumber(oB.row.annualBusinessMilesBeforeSegment);
			if (bMilesA && !bMilesB) { return -1; }
			if (!bMilesA && bMilesB) { return 1; }
			if (bMilesA && Number(oA.row.annualBusinessMilesBeforeSegment) !== Number(oB.row.annualBusinessMilesBeforeSegment)) {
				return Number(oA.row.annualBusinessMilesBeforeSegment) - Number(oB.row.annualBusinessMilesBeforeSegment);
			}
			return oA.index - oB.index;
		}).map(function (oEntry) {
			return oEntry.row;
		});
	}

	/**
	 * Puts expense or mileage rows under their trips: the claim's trips in order, then
	 * the rows without a trip. Within each group the rows follow the selected date order. Each row
	 * gets its group (groupKey, groupTitle, groupSub) and groupFirst on the first row of
	 * a group, so the page can show the trip's header above that row.
	 * @param {object[]} aRows expense or mileage rows
	 * @param {object[]} aTrips the claim's trips, each with title and groupSub set
	 * @param {string} sDateProperty the ISO date field used to sort
	 * @param {string} sUnassignedTitle the header of the rows without a trip
	 * @param {boolean} [bDescending] true to show newer dated rows first within each group
	 * @returns {object[]} the rows in display order
	 */
	function groupRowsByTrip(aRows, aTrips, sDateProperty, sUnassignedTitle, bDescending) {
		var mOrder = {};
		(aTrips || []).forEach(function (oTrip, iIndex) {
			mOrder[oTrip.ID] = iIndex;
		});
		var iUnassigned = (aTrips || []).length;
		var aSorted = sortRowsByDate(aRows, sDateProperty, bDescending).map(function (oRow, iIndex) {
			var bHasTrip = !!oRow.trip_ID && Object.prototype.hasOwnProperty.call(mOrder, oRow.trip_ID);
			return { row: oRow, index: iIndex, group: bHasTrip ? mOrder[oRow.trip_ID] : iUnassigned };
		}).sort(function (oA, oB) {
			return oA.group - oB.group || oA.index - oB.index;
		});
		var sPreviousKey = null;
		return aSorted.map(function (oEntry) {
			var oRow = oEntry.row;
			var oTrip = oEntry.group < iUnassigned ? aTrips[oEntry.group] : null;
			oRow.groupKey = oTrip ? String(oEntry.group).padStart(3, "0") : "999";
			oRow.groupTitle = oTrip ? oTrip.title : sUnassignedTitle;
			oRow.groupSub = oTrip ? oTrip.groupSub : "";
			oRow.groupFirst = oRow.groupKey !== sPreviousKey;
			sPreviousKey = oRow.groupKey;
			return oRow;
		});
	}

	/**
	 * @param {number} fAmount an amount
	 * @param {string} sCurrency GBP, INR, …
	 * @returns {string} e.g. "£1,234.50"
	 */
	function money(fAmount, sCurrency) {
		var sSymbol = SYMBOL_OF_CURRENCY[sCurrency];
		var sNumber = round2(fAmount || 0).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
		return sSymbol ? sSymbol + sNumber : sNumber + " " + (sCurrency || "");
	}

	/**
	 * Splits a tax-inclusive gross amount into net and tax, exactly as the service
	 * does when it saves the claim (splitVAT in ExpenseService srv/lib/calc.js):
	 * the net is rounded first and the tax is what is left, so the page shows the
	 * same pennies the service stores (e.g. £83.67 at 20% → net 69.73, tax 13.94).
	 * @param {number} fGross the amount paid, tax included
	 * @param {number} fRate the tax rate as a fraction, e.g. 0.2
	 * @returns {{gross: number, net: number, tax: number}} the split
	 */
	function taxSplit(fGross, fRate) {
		var fRounded = round2(fGross || 0);
		var fUsedRate = fRate > 0 ? fRate : 0;
		var fNet = round2(fRounded / (1 + fUsedRate));
		var fTax = round2(fRounded - fNet);
		return { gross: fRounded, net: fNet, tax: fTax };
	}

	/**
	 * The claim's totals: the service's saved figures where it has them, otherwise
	 * worked out from the lines.
	 * @param {object} oClaim the claim with items and mileageClaims
	 * @param {function} fnTaxRate (vatType) → rate for the claim's country
	 * @returns {{net: number, tax: number, total: number}} the totals
	 */
	/**
	 * The amount of one mileage line. A saved line shows the amount the service stored.
	 * A line still waiting for the service (or a draft without an amount yet) is worked out
	 * like the service does: miles x rate, plus the passenger rate for every colleague
	 * carried on a UK own car/van line.
	 * @param {object} oMileage mileage line
	 * @param {string} sCountry claim country
	 * @param {number} [fPassengerRate] published passenger rate per mile (default 0.05)
	 * @returns {number} amount in the claim currency
	 */
	function mileageAmount(oMileage, sCountry, fPassengerRate) {
		var fSaved = oMileage.totalAmount === null || oMileage.totalAmount === undefined || oMileage.totalAmount === "" ? NaN : Number(oMileage.totalAmount);
		if (!oMileage.ratePending && isFinite(fSaved)) {
			return round2(fSaved);
		}
		var fMiles = Number(oMileage.milesCount) || 0;
		var fAmount = fMiles * (Number(oMileage.ratePerMile) || 0);
		if (sCountry === "UK" && oMileage.vehicleType === "OWN_CAR_VAN") {
			var fRate = fPassengerRate === null || fPassengerRate === undefined || isNaN(fPassengerRate) ? 0.05 : Number(fPassengerRate);
			fAmount += fMiles * Math.max(0, Math.floor(Number(oMileage.passengerCount) || 0)) * fRate;
		}
		return round2(fAmount);
	}

	/**
	 * Whether a line has a receipt file the service can send back. A line can be marked
	 * as having a receipt without a stored file; opening it would give a blank page.
	 * @param {object} oItem expense line (or journey attachment with fileName)
	 * @returns {boolean} true when a file name or type is stored
	 */
	function hasReceiptFile(oItem) {
		return !!(oItem && (oItem.receiptAttached || oItem.fileName) && (oItem.receiptMimeType || oItem.receiptFileName || oItem.fileName));
	}

	/**
	 * @param {Object<string,string>} mDefaults default tax per "country|expenseType"
	 * @param {string} sCountry claim country
	 * @param {string} sType expense type code
	 * @returns {string} the default tax code, or "" when none is set
	 */
	function defaultTaxOf(mDefaults, sCountry, sType) {
		return (mDefaults && mDefaults[sCountry + "|" + sType]) || "";
	}

	/**
	 * The tax type a line is worked out with when nobody picked one. The service applies the
	 * same order when the claim is saved:
	 *  1. no receipt: No VAT (NV)
	 *  2. bought outside the UK: Exempt (EX)
	 *  3. the default of the expense type for the claim's country
	 *  4. standard (STD)
	 * @param {object} oItem the line (receiptAttached, boughtOutsideUK, expenseType_code)
	 * @param {string} sCountry claim country
	 * @param {Object<string,string>} mDefaults default tax per "country|expenseType"
	 * @param {string[]} [aCodes] tax codes the country offers; NV and EX are used only when offered
	 * @returns {string} the tax code
	 */
	function chainTax(oItem, sCountry, mDefaults, aCodes) {
		var offered = function (sCode) { return !aCodes || aCodes.indexOf(sCode) >= 0; };
		if (!oItem.receiptAttached && offered("NV")) {
			return "NV";
		}
		if (oItem.boughtOutsideUK && offered("EX")) {
			return "EX";
		}
		return defaultTaxOf(mDefaults, sCountry, oItem.expenseType_code) || "STD";
	}

	/**
	 * The tax type a line should switch to after its expense type, Bought in or receipt
	 * changed. Only a line that was on the chain's answer moves; a tax type the user picked
	 * (or one saved that is not the chain's answer) stays.
	 * @param {object} oItem the line, already holding the new values
	 * @param {object} oBefore the values that changed, as they were before (any of
	 *   expenseType_code, boughtOutsideUK, receiptAttached)
	 * @param {string} sCountry claim country
	 * @param {Object<string,string>} mDefaults default tax per "country|expenseType"
	 * @param {string[]} [aCodes] tax codes the country offers
	 * @returns {string|null} the tax code to set, or null to leave the line alone
	 */
	function taxAfterChange(oItem, oBefore, sCountry, mDefaults, aCodes) {
		// A line paid abroad stays zero rated, and a tax type the user chose stays as chosen
		if (oItem.vatTypeTouched || oItem.originalCurrency) {
			return null;
		}
		var sNew = chainTax(oItem, sCountry, mDefaults, aCodes);
		if (!oItem.vatType) {
			return sNew;
		}
		var sOld = chainTax(Object.assign({}, oItem, oBefore), sCountry, mDefaults, aCodes);
		return oItem.vatType === sOld && sNew !== sOld ? sNew : null;
	}

	/**
	 * The tax type shown for a line: its own, else the one the chain works out.
	 * @param {object} oItem the line
	 * @param {string} sCountry claim country
	 * @param {Object<string,string>} mDefaults default tax per "country|expenseType"
	 * @param {string[]} [aCodes] tax codes the country offers
	 * @returns {string} the tax code
	 */
	function appliedTax(oItem, sCountry, mDefaults, aCodes) {
		return oItem.vatType || chainTax(oItem, sCountry, mDefaults, aCodes);
	}

	function claimTotals(oClaim, fnTaxRate) {
		var fNet = 0;
		var fTax = 0;
		var fTotal = 0;
		(oClaim.items || []).forEach(function (oItem) {
			var oSplit = taxSplit(oItem.grossAmount, fnTaxRate(oItem.vatType));
			fNet += oSplit.net;
			fTax += oSplit.tax;
			fTotal += oSplit.gross;
		});
		var fPassengerRate = oClaim.policyGuidance ? oClaim.policyGuidance.passengerRate : undefined;
		(oClaim.mileageClaims || []).forEach(function (oMileage) {
			var fAmount = mileageAmount(oMileage, oClaim.country, fPassengerRate);
			fNet += fAmount;
			fTotal += fAmount;
		});
		return { net: round2(fNet), tax: round2(fTax), total: round2(fTotal) };
	}

	/** @returns {string[]} the fields an item still needs (date, type, gross) */
	function missingItemFields(oItem) {
		var aMissing = [];
		if (isBlank(oItem.expenseDate)) { aMissing.push("date"); }
		if (isBlank(oItem.expenseType_code)) { aMissing.push("type"); }
		if (!(Number(oItem.grossAmount) > 0)) { aMissing.push("gross"); }
		return aMissing;
	}

	/** @returns {string[]} the fields a mileage line still needs */
	function missingMileageFields(oMileage, sCountry, oGuidance, aMileage) {
		var aMissing = [];
		if (isBlank(oMileage.tripDate)) { aMissing.push("date"); }
		if (isBlank(oMileage.destination)) { aMissing.push("destination"); }
		if (isBlank(oMileage.reasonForTrip)) { aMissing.push("reason"); }
		if (!(Number(oMileage.milesCount) > 0)) { aMissing.push("miles"); }
		if (mileageVehicleInvalid(oMileage, sCountry, oGuidance)) { aMissing.push("vehicle"); }
		if (oMileage.vehicleType === "OWN_CAR_VAN" && sCountry === "UK" && oGuidance
			&& oMileage.tripDate >= oGuidance.mileageEffectiveFrom && oMileage.tripDate <= oGuidance.mileageEffectiveTo) {
			if (oMileage.mileageBandAcknowledged !== true) { aMissing.push("mileageAcknowledgement"); }
			if (oMileage.isFirstCarVanSegment && !(Number(oMileage.annualBusinessMilesBeforeSegment) >= 0)) { aMissing.push("annualMiles"); }
			var aAllowedRates = [Number(oGuidance.carVanFirstRate), Number(oGuidance.carVanLaterRate)];
			if (aAllowedRates.indexOf(Number(oMileage.ratePerMile)) < 0) { aMissing.push("mileageRate"); }
			var fExpectedRate = mileageRateForSegment(oMileage, aMileage || [], oGuidance);
			if (fExpectedRate !== null && Number(oMileage.ratePerMile) !== fExpectedRate) { aMissing.push("mileageRateBand"); }
			if (mileageBandCrossesThreshold(oMileage, aMileage || [], oGuidance)) { aMissing.push("mileageBandCrossing"); }
		}
		return aMissing;
	}

	/**
	 * The service stores a rate with four decimals, so it may come back as "0.5500" or 0.55.
	 * The rate selector compares plain text keys, so both sides use this one form.
	 * @returns {string} the rate as text without trailing zeros, or "" when there is none
	 */
	function rateKey(vRate) {
		return vRate === null || vRate === undefined || vRate === "" || isNaN(Number(vRate)) ? "" : String(Number(vRate));
	}

	function mileageBandCrossesThreshold(oTarget, aMileage, oGuidance) {
		return !!mileageSplitDetails(oTarget, aMileage, oGuidance);
	}

	function mileageRateForSegment(oTarget, aMileage, oGuidance) {
		var fMilesBefore = mileageBeforeSegment(oTarget, aMileage, oGuidance);
		var fFirstRate = Number(oGuidance.carVanFirstRate);
		var fLaterRate = Number(oGuidance.carVanLaterRate);
		if (fMilesBefore === null || !(fFirstRate > 0) || !(fLaterRate > 0)) { return null; }
		return fMilesBefore < (Number(oGuidance.carVanFirstBandMiles) || 10000) ? fFirstRate : fLaterRate;
	}

	function mileageBeforeSegment(oTarget, aMileage, oGuidance) {
		var aCars = (aMileage || []).filter(function (oLine) {
			return oLine.vehicleType === "OWN_CAR_VAN" && oLine.tripDate >= oGuidance.mileageEffectiveFrom
				&& oLine.tripDate <= oGuidance.mileageEffectiveTo;
		});
		if (!aCars.length && oTarget.vehicleType === "OWN_CAR_VAN" && oTarget.tripDate >= oGuidance.mileageEffectiveFrom
			&& oTarget.tripDate <= oGuidance.mileageEffectiveTo) { aCars = [oTarget]; }
		aCars = sortRowsByDate(aCars, "tripDate");
		var fMilesBefore = Number(aCars[0] && aCars[0].annualBusinessMilesBeforeSegment);
		if (!(fMilesBefore >= 0)) { return null; }
		for (var i = 0; i < aCars.length; i++) {
			if (aCars[i].ID === oTarget.ID) { return fMilesBefore; }
			fMilesBefore += Number(aCars[i].milesCount) || 0;
		}
		return null;
	}

	function mileageSplitDetails(oTarget, aMileage, oGuidance) {
		var aCars = (aMileage || []).filter(function (oLine) {
			return oLine.vehicleType === "OWN_CAR_VAN" && oLine.tripDate >= oGuidance.mileageEffectiveFrom
				&& oLine.tripDate <= oGuidance.mileageEffectiveTo;
		});
		if (!aCars.length && oTarget.vehicleType === "OWN_CAR_VAN" && oTarget.tripDate >= oGuidance.mileageEffectiveFrom
			&& oTarget.tripDate <= oGuidance.mileageEffectiveTo) { aCars = [oTarget]; }
		aCars = sortRowsByDate(aCars, "tripDate");
		var fMilesBefore = Number(aCars[0] && aCars[0].annualBusinessMilesBeforeSegment);
		if (!(fMilesBefore >= 0)) { return null; }
		var fBand = Number(oGuidance.carVanFirstBandMiles) || 10000;
		for (var i = 0; i < aCars.length; i++) {
			var oLine = aCars[i];
			var fMiles = Number(oLine.milesCount) || 0;
			var fEnd = fMilesBefore + fMiles;
			if (oLine.ID === oTarget.ID && fMilesBefore < fBand && fEnd > fBand) {
				return {
					firstMiles: round2(fBand - fMilesBefore),
					remainingMiles: round2(fEnd - fBand),
					milesBefore: fMilesBefore,
					remainingBefore: fBand
				};
			}
			fMilesBefore = fEnd;
		}
		return null;
	}

	function mileageVehicleInvalid(oMileage, sCountry, oGuidance) {
		var bPublishedMileage = sCountry === "UK" && oGuidance && oMileage.tripDate >= oGuidance.mileageEffectiveFrom
			&& oMileage.tripDate <= oGuidance.mileageEffectiveTo;
		if (!bPublishedMileage) { return false; }
		var sVehicle = oMileage.vehicleType;
		return isBlank(sVehicle) || sVehicle === "LEGACY_UNKNOWN" || sVehicle === "COMPANY_ELECTRIC_CAR"
			|| ["OWN_CAR_VAN", "MOTORCYCLE", "BICYCLE"].indexOf(sVehicle) < 0
			|| (sVehicle === "BICYCLE" && oGuidance.bicycleEffectiveFrom && oMileage.tripDate < oGuidance.bicycleEffectiveFrom);
	}

	/**
	 * The checks on one item, each saying who has to act:
	 *  need "you"  fix before submitting (blocks the claim unless it can be waved off)
	 *  need "fyi"  fine to submit; the approver will see it
	 * @param {object} oItem the item (with the page's own scanConfidence, detectedType
	 *   and dismissed list, when it has them)
	 * @param {object} oContext { items, policy, types (code → type), currency, bundle }
	 *   bundle is the app's i18n resource bundle; every text a check shows comes from it
	 * @returns {{checks: object[], you: object[], fyi: object[], state: string}} the checks;
	 *   state is "none" (nothing typed yet), "input" (something to fix) or "ok"
	 */
	function itemChecks(oItem, oContext) {
		var fGross = Number(oItem.grossAmount) || 0;
		var aChecks = [];
		var aDismissed = oItem.dismissed || [];

		if (isBlank(oItem.expenseType_code) || !(fGross > 0)) {
			return { checks: [], you: [], fyi: [], state: "none" };
		}

		var oBundle = oContext.bundle;
		var bHasReason = !isBlank(oItem.reasonForTrip);
		var oType = oContext.types[oItem.expenseType_code] || {};
		var sTypeName = oType.description || oBundle.getText("exCheckThisType");
		var oPolicy = oContext.policy || {};

		function addCheck(oCheck) {
			if (oCheck.key && aDismissed.indexOf(oCheck.key) >= 0) {
				return;
			}
			aChecks.push(oCheck);
		}

		// Daily limits (the service's FOOD and HOTEL rules): a warning, never a block
		var mLimits = {
			FOOD: { limit: oPolicy.mealDailyLimit, overKey: "exCheckOverMealLimit", withinKey: "exCheckWithinMealLimit" },
			HOTEL: { limit: oPolicy.hotelDailyLimit, overKey: "exCheckOverHotelLimit", withinKey: "exCheckWithinHotelLimit" }
		};
		var oLimit = mLimits[oItem.expenseType_code];
		if (oLimit && Number(oLimit.limit) > 0) {
			var aSameDay = (oContext.items || []).filter(function (oOther) {
				return oOther.expenseType_code === oItem.expenseType_code && oOther.expenseDate === oItem.expenseDate;
			});
			var fDayTotal = round2(aSameDay.reduce(function (fSum, oOther) {
				return fSum + (Number(oOther.grossAmount) || 0);
			}, 0));
			var sDayTotal = money(fDayTotal, oContext.currency);
			var sDayLimit = money(oLimit.limit, oContext.currency);
			var bOverLimit = fDayTotal > Number(oLimit.limit);
			// The limit is for the whole day, so only the first line of that type and day
			// carries the flag. The other lines of that day get no row.
			var bFirstOfDay = aSameDay.length === 0 || aSameDay[0].ID === oItem.ID;
			if (bOverLimit && bFirstOfDay) {
				aChecks.push({
					status: "flag",
					need: bHasReason ? "fyi" : "you",
					label: oBundle.getText(oLimit.overKey),
					detail: oBundle.getText(bHasReason ? "exCheckDayTotal" : "exCheckDayTotalExplain", [sDayTotal, sDayLimit]),
					fix: bHasReason ? null : "reason",
					fixText: oBundle.getText("exCheckAddReason")
				});
			} else if (!bOverLimit) {
				aChecks.push({
					status: "ok",
					label: oBundle.getText(oLimit.withinKey),
					detail: oBundle.getText("exCheckDayTotal", [sDayTotal, sDayLimit])
				});
			}
		}

		// What the receipt reading said
		if (oItem.detectedType && oItem.detectedType !== oItem.expenseType_code) {
			var sDetectedName = (oContext.types[oItem.detectedType] || {}).description || oItem.detectedType;
			addCheck({
				key: "mismatch", status: "flag", need: "you", label: oBundle.getText("exCheckTypeMismatch"),
				detail: oBundle.getText("exCheckTypeMismatchDetail", [sDetectedName]),
				fix: "use-detected", fixText: oBundle.getText("exCheckUseDetected"), dismissText: oBundle.getText("exCheckKeepMine")
			});
		}
		if (oItem.scanConfidence !== null && oItem.scanConfidence !== undefined && oItem.scanConfidence < LOW_CONFIDENCE) {
			var iPercent = Math.round(oItem.scanConfidence * 100);
			addCheck({
				key: "lowconf", status: "flag", need: "you", label: oBundle.getText("exCheckLowConfidence"),
				detail: oBundle.getText("exCheckLowConfidenceDetail", [iPercent]),
				dismissText: oBundle.getText("exCheckLooksRight")
			});
		}

		// Possible duplicate (the service's warning)
		var bDuplicate = (oContext.items || []).some(function (oOther) {
			return oOther.ID !== oItem.ID && oOther.expenseType_code === oItem.expenseType_code &&
				oOther.expenseDate === oItem.expenseDate && round2(oOther.grossAmount) === round2(fGross);
		});
		if (bDuplicate) {
			addCheck({
				key: "dup", status: "flag", need: "you", label: oBundle.getText("exCheckDuplicate"),
				detail: oBundle.getText("exCheckDuplicateDetail"), dismissText: oBundle.getText("exCheckNotDuplicate")
			});
		}

		// No future dates (blocking on the service)
		if (oItem.expenseDate && oItem.expenseDate > todayIso()) {
			aChecks.push({
				status: "block", need: "you", label: oBundle.getText("exCheckFutureDate"),
				detail: oBundle.getText("exCheckFutureDateDetail"), fix: "edit", fixText: oBundle.getText("exCheckFixDate")
			});
		}

		// A banking app screenshot shows the payment, not the tax: ask for the receipt
		if (isFromScreenshot(oItem)) {
			addCheck({
				key: "shot", status: "flag", need: "you", label: oBundle.getText("exCheckScreenshot"),
				detail: oBundle.getText("exCheckScreenshotDetail"),
				fix: "attach", fixText: oBundle.getText("exCheckAttachReceipt"), dismissText: oBundle.getText("exCheckKeepScreenshot")
			});
		}

		// Receipt: required for most types (blocking on the service)
		if (oItem.receiptAttached) {
			aChecks.push({ status: "ok", label: oBundle.getText("exCheckReceiptAttached"), detail: oItem.receiptFileName || "" });
		} else if (oType.requiresReceipt) {
			aChecks.push({
				status: "block", need: "you", label: oBundle.getText("exCheckReceiptRequired"),
				detail: oBundle.getText("exCheckReceiptRequiredDetail", [sTypeName]),
				fix: "attach", fixText: oBundle.getText("exCheckAttachReceipt")
			});
		} else {
			aChecks.push({
				status: "info", label: oBundle.getText("exCheckNoReceiptNeeded"),
				detail: oBundle.getText("exCheckNoReceiptNeededDetail", [sTypeName])
			});
		}

		// Spending abroad carries no reclaimable tax
		if (oItem.originalCurrency && oItem.originalCurrency !== oContext.currency) {
			aChecks.push({
				status: "info", label: oBundle.getText("exCheckNoTax"),
				detail: oBundle.getText("exCheckNoTaxDetail", [oItem.originalCurrency])
			});
		}

		var aYou = aChecks.filter(function (oCheck) { return oCheck.need === "you"; });
		var aFyi = aChecks.filter(function (oCheck) { return oCheck.need === "fyi"; });
		return { checks: aChecks, you: aYou, fyi: aFyi, state: aYou.length || missingItemFields(oItem).length ? "input" : "ok" };
	}

	/**
	 * A trip nobody filled in and no line uses (for example one added by a click): it counts
	 * for nothing and does not block submitting. A trip with anything filled in, or with a line on it,
	 * is checked like any other.
	 * @param {object} oTrip the trip
	 * @param {object[]} aItems the claim's expense lines
	 * @param {object[]} aMileage the claim's mileage lines
	 * @returns {boolean} true when the trip is empty and unused
	 */
	function isUntouchedTrip(oTrip, aItems, aMileage) {
		var bEmpty = isBlank(oTrip.reason) && isBlank(oTrip.startDate) && isBlank(oTrip.endDate)
			&& !oTrip.rechargeable && isBlank(oTrip.projectCode) && isBlank(oTrip.projectName);
		var fnUsesTrip = function (oLine) { return oLine.trip_ID === oTrip.ID; };
		return bEmpty && !(aItems || []).some(fnUsesTrip) && !(aMileage || []).some(fnUsesTrip);
	}

	/**
	 * What is wrong between a line and the trip it is assigned to. A line with no trip is fine:
	 * it is not forced onto one.
	 * @param {object|undefined} oTrip the line's trip, empty when none is chosen
	 * @param {string} sDate the line's date (expense date or trip date)
	 * @returns {string} "" when fine, else "lineDate" (line has no date), "tripDates" (trip has
	 *   no start or end) or "outside" (date is not within the trip's dates)
	 */
	function tripProblem(oTrip, sDate) {
		if (!oTrip) { return ""; }
		if (!sDate) { return "lineDate"; }
		if (!oTrip.startDate || !oTrip.endDate) { return "tripDates"; }
		return sDate < oTrip.startDate || sDate > oTrip.endDate ? "outside" : "";
	}

	/**
	 * What is left to do before a claim can be submitted.
	 * @param {object} oClaim the claim
	 * @param {object} oContext as for itemChecks
	 * @returns {{toFix: number, flagged: number, reading: number, empty: boolean, firstToFix: string|null}}
	 */
	function readiness(oClaim, oContext) {
		var iToFix = 0;
		var iFlagged = 0;
		var iReading = 0;
		var sFirst = null;
		var aItems = oClaim.items || [];
		var aMileage = oClaim.mileageClaims || [];
		var aTrips = oClaim.trips || [];
		var mTrips = {};
		aTrips.forEach(function (oTrip) {
			mTrips[oTrip.ID] = oTrip;
			if (isUntouchedTrip(oTrip, aItems, aMileage)) {
				return;
			}
			if (isBlank(oTrip.reason) || isBlank(oTrip.startDate) || isBlank(oTrip.endDate) || oTrip.startDate > oTrip.endDate) {
				iToFix++;
				sFirst = sFirst || "trip:" + oTrip.ID;
			}
		});

		aItems.forEach(function (oItem) {
			if (oItem.reading) {
				iReading++;
				return;
			}
			var oChecks = itemChecks(oItem, oContext);
			var oTrip = mTrips[oItem.trip_ID];
			var bTripMismatch = !!tripProblem(oTrip, oItem.expenseDate);
			if (missingItemFields(oItem).length || oChecks.you.length || bTripMismatch) {
				iToFix++;
				sFirst = sFirst || oItem.ID;
			}
			if (oChecks.fyi.length) {
				iFlagged++;
			}
		});
		aMileage.forEach(function (oMileage) {
			var oTrip = mTrips[oMileage.trip_ID];
			var bTripMismatch = !!tripProblem(oTrip, oMileage.tripDate);
			if (missingMileageFields(oMileage, oClaim.country, oContext.mileageGuidance, aMileage).length || (oMileage.tripDate && oMileage.tripDate > todayIso()) || bTripMismatch) {
				iToFix++;
				sFirst = sFirst || oMileage.ID;
			}
		});
		return { toFix: iToFix, flagged: iFlagged, reading: iReading, empty: !aItems.length && !aMileage.length, firstToFix: sFirst };
	}

	/**
	 * The expense lines a read receipt becomes:
	 *  - normally one line at the receipt total, with the receipt's own type, confidence
	 *    and (on a home-currency receipt) the VAT printed on it;
	 *  - when the service is set to itemise receipts and sends several printed lines that
	 *    add up to no more than what was charged, one line per printed line, each with
	 *    its own type (the service sends no printed lines by default).
	 * The AI reads printed lines in the receipt's own currency; abroad they are
	 * converted at the receipt's rate, so each line's amount and its original amount
	 * agree (the service checks that when the claim is saved).
	 * @param {object} oReading the service's reading of the receipt (ReceiptDraft)
	 * @param {string} sClaimCurrency the claim's currency, e.g. GBP
	 * @param {boolean} [bScreenshot] read from a banking app screenshot: always one
	 *   line, its notes starting with SCREENSHOT_NOTE
	 * @returns {object[]} one item to create per line, plus scanConfidence and
	 *   detectedType for the page's own checks
	 */
	function linesFromReading(oReading, sClaimCurrency, bScreenshot) {
		var bForeign = !!oReading.isForeign;
		var fRate = Number(oReading.fxRate) || null;
		var aPrinted = Array.isArray(oReading.lineItems) ? oReading.lineItems : [];
		var bItemised = !bScreenshot && aPrinted.length > 1 && !oReading.lineItemsExceedTotal;

		// The VAT printed on a home-currency receipt, or null (foreign receipt, nothing read).
		// The service keeps it when it matches its own calculation and works it out again otherwise.
		var fPrintedVat = bForeign || oReading.vatAmount === null || oReading.vatAmount === undefined
			? null : Number(oReading.vatAmount);

		var fnLine = function (fReceiptAmount, fHomeAmount, sType, sNotes, fVatAmount) {
			return {
				expenseDate: oReading.expenseDate || null,
				expenseType_code: sType || null,
				merchant: oReading.vendor || "",
				destination: oReading.vendor || "",
				grossAmount: fHomeAmount === null || isNaN(fHomeAmount) ? null : round2(fHomeAmount),
				vatType: oReading.vatType || (bForeign ? "ZR" : "STD"),
				vatAmount: fVatAmount === undefined || isNaN(fVatAmount) ? null : fVatAmount,
				originalAmount: bForeign ? fReceiptAmount : null,
				originalCurrency: bForeign ? oReading.currency : null,
				fxRate: bForeign ? fRate : null,
				fxTargetCurrency: bForeign ? sClaimCurrency : null,
				notes: sNotes || null,
				scanConfidence: oReading.confidence === null || oReading.confidence === undefined ? null : Number(oReading.confidence),
				detectedType: sType || null
			};
		};

		if (!bItemised) {
			var fHome = Number(bForeign ? oReading.homeAmount : oReading.grossAmount);
			var sNotes = bScreenshot ? [SCREENSHOT_NOTE, oReading.notes].filter(Boolean).join(" · ") : oReading.notes;
			return [fnLine(bForeign ? Number(oReading.grossAmount) : null, fHome, oReading.matchedType, sNotes, fPrintedVat)];
		}
		return aPrinted.map(function (oPrinted) {
			var fAmount = Number(oPrinted.amount);
			var fHomeLine = bForeign ? (fRate ? fAmount * fRate : null) : fAmount;
			var sNotes = [oPrinted.description, oPrinted.notes].filter(Boolean).join(" · ");
			return fnLine(bForeign ? fAmount : null, fHomeLine, oPrinted.matchedType, sNotes);
		});
	}

	function isEditable(sStatus) {
		return sStatus === "Draft" || sStatus === "Returned";
	}

	function isPending(sStatus) {
		return sStatus === "Submitted" || sStatus === "FirstApproved";
	}

	/**
	 * Some employee records carry the system's 32-character record key where the
	 * employee number should be. That key means nothing to a person, so it is not shown.
	 * @param {string} sNumber the employee number stored on the claim
	 * @returns {string} the number, or "" when it is only a system key
	 */
	function employeeNumberText(sNumber) {
		var bSystemKey = /^[0-9A-F]{32}$/i.test(sNumber || "");
		return bSystemKey ? "" : (sNumber || "");
	}

	/**
	 * UK policy guidance shown beside claim inputs. The service owns mileage totals;
	 * own-car band choice is explicitly declared by the claimant and is not verified.
	 * @param {string} sCountry claim country
	 * @param {sap.base.i18n.ResourceBundle} oBundle application text bundle
	 * @returns {{mileage: string, hotel: string}|null} notes for UK claims only
	 */
	function policyGuidance(sCountry, oBundle, oPublished) {
		if (sCountry !== "UK" || !oBundle) {
			return null;
		}
		if (oPublished) {
			return {
				carVanFirstRate: Number(oPublished.carVanFirstRate),
				carVanLaterRate: Number(oPublished.carVanLaterRate),
				passengerRate: Number(oPublished.passengerRate),
				carVanFirstRateKey: rateKey(oPublished.carVanFirstRate),
				carVanLaterRateKey: rateKey(oPublished.carVanLaterRate),
				carVanFirstRateText: oBundle.getText("exMileageRateDynamic", [Math.round(Number(oPublished.carVanFirstRate) * 100)]),
				carVanLaterRateText: oBundle.getText("exMileageRateDynamic", [Math.round(Number(oPublished.carVanLaterRate) * 100)]),
				mileage: oBundle.getText("exMileagePolicyDynamic", [
					oPublished.mileageEffectiveFrom, oPublished.mileageEffectiveTo,
					Math.round(Number(oPublished.carVanFirstRate) * 100), oPublished.carVanFirstBandMiles,
					Math.round(Number(oPublished.carVanLaterRate) * 100), Math.round(Number(oPublished.motorcycleRate) * 100),
					Math.round(Number(oPublished.passengerRate) * 100), Math.round(Number(oPublished.bicycleRate) * 100),
					oPublished.bicycleEffectiveFrom
				]),
				mileageHistory: oPublished.mileageHistoryNote,
			mileageDeclaration: oBundle.getText("exMileageClaimantDeclaration"),
				mileageUnsupported: oPublished.companyEvNote,
				mileageUnknown: oBundle.getText("exMileageUnknown"),
				hotel: oBundle.getText("exHotelPolicyDynamic", [
					oPublished.hotelStatus, oPublished.hotelPublishedOn,
					Number(oPublished.hotelCentralLondonLimit).toFixed(0), Number(oPublished.hotelMajorCityLimit).toFixed(0),
					Number(oPublished.hotelOtherUkLimit).toFixed(0)
				]),
				hotelLine: oBundle.getText("exHotelPolicyLine", [
					Number(oPublished.hotelCentralLondonLimit).toFixed(0), Number(oPublished.hotelMajorCityLimit).toFixed(0),
					Number(oPublished.hotelOtherUkLimit).toFixed(0)
				]),
				hotelOverseas: oPublished.overseasHotelNote,
				hotelException: oPublished.hotelExceptionNote,
				hotelAdvisory: oBundle.getText("exHotelAdvisoryOnly")
			};
		}
		return {
			carVanFirstRate: 0.55,
			carVanLaterRate: 0.25,
			passengerRate: 0.05,
			carVanFirstRateKey: rateKey(0.55),
			carVanLaterRateKey: rateKey(0.25),
			carVanFirstRateText: oBundle.getText("exMileageRateDynamic", [55]),
			carVanLaterRateText: oBundle.getText("exMileageRateDynamic", [25]),
			mileage: oBundle.getText("exMileagePolicyNote"),
			mileageHistory: oBundle.getText("exMileageFallbackNote"),
			mileageDeclaration: oBundle.getText("exMileageClaimantDeclaration"),
			mileageUnsupported: oBundle.getText("exMileageUnsupported"),
			mileageCompanyRates: "",
			mileageUnknown: oBundle.getText("exMileageUnknown"),
			hotel: oBundle.getText("exHotelPolicyNote"),
			hotelLine: oBundle.getText("exHotelPolicyLine", [180, 130, 110]),
			hotelOverseas: oBundle.getText("exHotelPolicyOverseas"),
			hotelException: oBundle.getText("exHotelPolicyApprovals"),
			hotelAdvisory: oBundle.getText("exHotelAdvisoryOnly")
		};
	}

	return {
		STATUS: STATUS,
		CURRENCY_OF_COUNTRY: CURRENCY_OF_COUNTRY,
		countryName: countryName,
		SCREENSHOT_NOTE: SCREENSHOT_NOTE,
		sortRowsByDate: sortRowsByDate,
		newestFirst: newestFirst,
		groupRowsByTrip: groupRowsByTrip,
		isFromScreenshot: isFromScreenshot,
		round2: round2,
		todayIso: todayIso,
		claimPeriodOf: claimPeriodOf,
		money: money,
		taxSplit: taxSplit,
		claimTotals: claimTotals,
		mileageAmount: mileageAmount,
		hasReceiptFile: hasReceiptFile,
		defaultTaxOf: defaultTaxOf,
		chainTax: chainTax,
		taxAfterChange: taxAfterChange,
		appliedTax: appliedTax,
		tripProblem: tripProblem,
		isUntouchedTrip: isUntouchedTrip,
		missingItemFields: missingItemFields,
		missingMileageFields: missingMileageFields,
		mileageCountText: mileageCountText,
		mileageVehicleInvalid: mileageVehicleInvalid,
		mileageBandCrossesThreshold: mileageBandCrossesThreshold,
		mileageSplitDetails: mileageSplitDetails,
		mileageBeforeSegment: mileageBeforeSegment,
		mileageRateForSegment: mileageRateForSegment,
		rateKey: rateKey,
		itemChecks: itemChecks,
		readiness: readiness,
		linesFromReading: linesFromReading,
		isEditable: isEditable,
		isPending: isPending,
		employeeNumberText: employeeNumberText,
		policyGuidance: policyGuidance,

		/**
		 * @param {string} sState a UI5 value state (None, Information, Success, Warning, Error)
		 * @returns {string} the phone pill's colour key (neu, info, ok, warn, crit)
		 */
		pillOf: function (sState) {
			return PILL_OF_STATE[sState] || "neu";
		},

		/**
		 * @param {string} sStatus the service's status, e.g. FirstApproved
		 * @param {sap.base.i18n.ResourceBundle} [oBundle] the app's i18n resource bundle;
		 *   without it the status key itself is shown
		 * @returns {{text: string, state: string}} the status as shown, and its pill colour
		 */
		statusOf: function (sStatus, oBundle) {
			var oStatus = STATUS[sStatus];
			if (!oStatus) {
				return { text: sStatus || "", state: "None" };
			}
			var sText = oBundle ? oBundle.getText(oStatus.textKey) : sStatus;
			return { text: sText, state: oStatus.state };
		},

		/**
		 * The claim country for a site key: UK* → UK, IN* → IN, anything else UK
		 * (the service's homeCountryFor rule).
		 * @param {string} sSiteKey e.g. UKOSW
		 * @returns {string} UK or IN
		 */
		countryOfSite: function (sSiteKey) {
			return String(sSiteKey || "").toUpperCase().indexOf("IN") === 0 ? "IN" : "UK";
		}
	};
});
