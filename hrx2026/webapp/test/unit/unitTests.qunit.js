// Starts QUnit and loads every unit test listed in AllTests.js.
// Open test/unit/unitTests.qunit.html (npm run unit-test).
window.QUnit = Object.assign({}, window.QUnit, { config: { autostart: false } });

// qunit-junit needs QUnit to be loaded already, so load them one after the other.
sap.ui.require(["sap/ui/thirdparty/qunit-2"], function (QUnit) {
	"use strict";

	sap.ui.require(["sap/ui/qunit/qunit-junit"], function () {
		sap.ui.require(["bsx/hrx/hrx2026/test/unit/AllTests"], function () {
			QUnit.start();
		});
	});
});
