/*global QUnit*/

sap.ui.define([
	"sap/ui/model/json/JSONModel",
	"bsx/hrx/hrx2026/controller/Home.controller"
], function (JSONModel, Controller) {
	"use strict";

	QUnit.module("Home Controller");

	QUnit.test("onInit sets up the home view, route and pickers", function (assert) {
		var oAppController = new Controller();
		var oHomeModel;
		var sModelName;
		var fnRouteHandler;
		var oRouteListener;
		var mPickerPlacements = {};

		var oComponent = {
			getComponentData: function () {
				return { startupParameters: { org: ["TEST"] } };
			},
			getRouter: function () {
				return {
					getRoute: function (sRouteName) {
						assert.strictEqual(sRouteName, "home", "attaches the Home route");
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
					return {
						setPlacement: function (sPlacement) {
							mPickerPlacements[sId] = sPlacement;
						}
					};
				}
			};
		};

		oAppController.onInit();

		assert.ok(oHomeModel instanceof JSONModel, "creates the home JSON model");
		assert.strictEqual(sModelName, "home", "sets the model on the home view");
		assert.strictEqual(oHomeModel.getProperty("/quick/ProjectID"), "", "starts with no quick-entry project");
		assert.strictEqual(oHomeModel.getProperty("/weekRings").length, 0, "starts with no week rings");
		assert.strictEqual(oHomeModel.getProperty("/cal/weekdays").length, 7, "initializes the calendar weekdays");
		assert.strictEqual(oAppController._sOrgId, "TEST", "uses the component startup organisation");
		assert.strictEqual(fnRouteHandler, oAppController._onRouteMatched, "attaches the route handler");
		assert.strictEqual(oRouteListener, oAppController, "binds the route handler to the controller");
		assert.deepEqual(mPickerPlacements, {
			qtProject: "Bottom",
			qlType: "Bottom",
			qlDuration: "Bottom"
		}, "places each picker below its field");
	});

});
