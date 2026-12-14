// Copies the design prototype's own icons into the app.
//
// The prototype (an HTML file) draws every icon from one JavaScript map, ICON, filled in a few
// places (const ICON = {...} and Object.assign(ICON, {...})). This script reads those blocks,
// runs them in an empty sandbox and writes each entry, unchanged, to
// webapp/img/icons/proto-<name>.svg. The paths, viewBox and stroke width are the prototype's;
// only the xmlns is added so the file works as an image. The stroke stays "currentColor":
// the views draw the icons as a CSS mask, so they take the colour of the button's text.
//
//   node tools/extract-proto-icons.js "<path to the prototype .html>"
//
// Run it again whenever the prototype changes. It only writes proto-*.svg files.
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const sPrototype = process.argv[2];
if (!sPrototype || !fs.existsSync(sPrototype)) {
	console.error("Usage: node tools/extract-proto-icons.js <path to the prototype .html>");
	process.exit(1);
}
const sOutFolder = path.join(__dirname, "..", "webapp", "img", "icons");
const sHtml = fs.readFileSync(sPrototype, "utf8");

/** Returns the text from the "{" at iStart to its matching "}", skipping quoted strings. */
function braceBlock(sText, iStart) {
	let iDepth = 0;
	let sQuote = "";
	for (let i = iStart; i < sText.length; i++) {
		const sChar = sText[i];
		if (sQuote) {
			if (sChar === "\\") {
				i++;
			} else if (sChar === sQuote) {
				sQuote = "";
			}
		} else if (sChar === "'" || sChar === '"' || sChar === "`") {
			sQuote = sChar;
		} else if (sChar === "{") {
			iDepth++;
		} else if (sChar === "}") {
			iDepth--;
			if (iDepth === 0) {
				return sText.slice(iStart, i + 1);
			}
		}
	}
	throw new Error("No closing brace found");
}

// The helpers the prototype uses to build most icons, e.g. S('<path .../>', strokeWidth)
const aHelpers = sHtml.match(/const \w+=\(\w+,\w+\)=>`<svg[^`]*`;/g);
if (!aHelpers) {
	console.error("No icon helper (const X=(d,sw)=>`<svg ...`) was found; the prototype changed. Update this script.");
	process.exit(1);
}

// Every place where the map is created or filled, as a statement we can run
const aStatements = [];
function collect(sStart, sPrefix, sSuffix) {
	let iFrom = 0;
	let iAt;
	while ((iAt = sHtml.indexOf(sStart, iFrom)) !== -1) {
		const iBrace = iAt + sStart.length - 1;
		aStatements.push({ iAt: iAt, sCode: sPrefix + braceBlock(sHtml, iBrace) + sSuffix });
		iFrom = iAt + 1;
	}
}
collect("const ICON={", "var ICON=", ";");
collect("Object.assign(ICON,{", "Object.assign(ICON,", ");");
aStatements.sort(function (a, b) {
	return a.iAt - b.iAt;
});

const oSandbox = {};
vm.createContext(oSandbox);
aHelpers.forEach(function (sHelper) {
	vm.runInContext(sHelper.replace("const ", "var "), oSandbox);
});
aStatements.forEach(function (oStatement) {
	vm.runInContext(oStatement.sCode, oSandbox);
});

const mIcons = oSandbox.ICON || {};
const aNames = Object.keys(mIcons).sort();
aNames.forEach(function (sName) {
	const sSvg = String(mIcons[sName]).replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ');
	fs.writeFileSync(path.join(sOutFolder, "proto-" + sName + ".svg"), sSvg + "\n");
});
console.log("Wrote " + aNames.length + " icons to " + sOutFolder + ":\n" + aNames.join(", "));
