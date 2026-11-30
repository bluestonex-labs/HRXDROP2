/*global QUnit*/

sap.ui.define([
	"sap/ui/model/json/JSONModel",
	"bsx/hrx/hrx2026/controller/Home.controller"
], function (JSONModel, Controller) {
	"use strict";

	QUnit.module("Home Controller");

	function initializeController(bPickerHasPlacement) {
		var oAppController = new Controller();
		var oHomeModel;
		var sModelName;
		var fnRouteHandler;
		var oRouteListener;
		var sRouteName;
		var mPickerPlacements = {};
		var iModelReads = 0;

		// onInit must not ask any model (the OData service) for data.
		// Every model read through the component or the controller is counted.
		var oComponent = {
			getModel: function () {
				iModelReads += 1;
			},
			getComponentData: function () {
				return { startupParameters: { org: ["TEST"] } };
			},
			getRouter: function () {
				return {
					getRoute: function (sName) {
						sRouteName = sName;
						return {
							attachPatternMatched: function (fnHandler, oListener) {
								fnRouteHandler = fnHandler;
								oRouteListener = oListener;
							}
						};
					}
				};
			}
		};

		oAppController.getOwnerComponent = function () {
			return oComponent;
		};
		oAppController.getModel = function () {
			iModelReads += 1;
		};
		oAppController.getView = function () {
			return {
				setModel: function (oModel, sName) {
					oHomeModel = oModel;
					sModelName = sName;
				}
			};
		};
		oAppController.getText = function (sKey) {
			return sKey === "homeDpWeekdays" ? "Mon,Tue,Wed,Thu,Fri,Sat,Sun" : "Today";
		};
		oAppController.byId = function (sId) {
			return {
				getPicker: function () {
					if (!bPickerHasPlacement) {
						return {};
					}

					return {
						setPlacement: function (sPlacement) {
							mPickerPlacements[sId] = sPlacement;
						}
					};
				}
			};
		};

		oAppController.onInit();

		return {
			controller: oAppController,
			homeModel: oHomeModel,
			modelName: sModelName,
			routeHandler: fnRouteHandler,
			routeListener: oRouteListener,
			routeName: sRouteName,
			modelReads: iModelReads,
			pickerPlacements: mPickerPlacements
		};
	}

	QUnit.test("onInit sets up the home view, route and desktop pickers", function (assert) {
		var oContext = initializeController(true);

		assert.strictEqual(oContext.routeName, "home", "looks up the Home route");
		assert.strictEqual(oContext.routeHandler, oContext.controller._onRouteMatched, "attaches the route handler");
		assert.ok(oContext.homeModel instanceof JSONModel, "creates the home JSON model");
		assert.strictEqual(oContext.modelName, "home", "sets the model on the home view");
		assert.strictEqual(oContext.homeModel.getProperty("/quick/ProjectID"), "", "starts with no quick-entry project");
		assert.strictEqual(oContext.homeModel.getProperty("/weekRings").length, 0, "starts with no week rings");
		assert.strictEqual(oContext.homeModel.getProperty("/cal/weekdays").length, 7, "initializes the calendar weekdays");
		assert.strictEqual(oContext.controller._sOrgId, "TEST", "uses the component startup organisation");
		assert.strictEqual(oContext.routeListener, oContext.controller, "binds the route handler to the controller");
		assert.strictEqual(oContext.modelReads, 0, "makes no service call during initialization");
		assert.deepEqual(oContext.pickerPlacements, {
			qtProject: "Bottom",
			qlType: "Bottom",
			qlDuration: "Bottom"
		}, "places each picker below its field");
	});

	QUnit.test("onInit supports phone pickers without placement", function (assert) {
		var oContext = initializeController(false);

		assert.ok(oContext.homeModel instanceof JSONModel, "creates the home model for phone view");
		assert.deepEqual(oContext.pickerPlacements, {}, "does not set placement on phone pickers");
		assert.strictEqual(oContext.routeHandler, oContext.controller._onRouteMatched, "attaches the Home route");
		assert.strictEqual(oContext.modelReads, 0, "makes no service call during initialization");
	});

});
