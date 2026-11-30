// Starts QUnit and loads every unit test listed in AllTests.js.
// Open test/unit/unitTests.qunit.html (npm run unit-test).
window.QUnit = Object.assign({}, window.QUnit, { config: { autostart: false } });

sap.ui.require([
	"sap/ui/thirdparty/qunit-2",
	"sap/ui/qunit/qunit-junit"
], function (QUnit) {
	"use strict";

	sap.ui.require(["bsx/hrx/hrx2026/test/unit/AllTests"], function () {
		QUnit.start();
	});
});
