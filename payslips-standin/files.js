/*
 * Dummy files for the payslips stand-in: a one-page text PDF and a zip, written by
 * hand so nothing needs installing. Not used by the app.
 */
"use strict";

/**
 * @param {Array<string>} lines the text, one line each
 * @returns {Buffer} a one-page A4 PDF
 */
function pdf(lines) {
	const esc = (s) => String(s).replace(/[\\()]/g, (c) => "\\" + c).replace(/[^\x20-\x7e]/g, "?");
	const text = ["BT", "/F1 12 Tf", "16 TL", "56 780 Td"]
		.concat(lines.map((line, i) => (i ? "T* " : "") + "(" + esc(line) + ") Tj"))
		.concat(["ET"]).join("\n");
	const objects = [
		"<< /Type /Catalog /Pages 2 0 R >>",
		"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
		"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
		"<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
		"<< /Length " + Buffer.byteLength(text) + " >>\nstream\n" + text + "\nendstream"
	];
	let out = "%PDF-1.4\n";
	const offsets = [];
	objects.forEach((body, i) => {
		offsets.push(Buffer.byteLength(out));
		out += (i + 1) + " 0 obj\n" + body + "\nendobj\n";
	});
	const xref = Buffer.byteLength(out);
	out += "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n" +
		offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("") +
		"trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n";
	return Buffer.from(out, "latin1");
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) {
		c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	}
	return c >>> 0;
});

function crc32(buffer) {
	let c = 0xffffffff;
	for (const byte of buffer) {
		c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
	}
	return (c ^ 0xffffffff) >>> 0;
}

/**
 * @param {Array<{name: string, data: Buffer}>} entries the files
 * @returns {Buffer} a zip holding them, uncompressed
 */
function zip(entries) {
	const parts = [];
	const central = [];
	let offset = 0;
	entries.forEach((entry) => {
		const name = Buffer.from(entry.name, "utf8");
		const crc = crc32(entry.data);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(0x0800, 6); // file names in UTF-8
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(entry.data.length, 18);
		local.writeUInt32LE(entry.data.length, 22);
		local.writeUInt16LE(name.length, 26);
		parts.push(local, name, entry.data);

		const dir = Buffer.alloc(46);
		dir.writeUInt32LE(0x02014b50, 0);
		dir.writeUInt16LE(20, 4);
		dir.writeUInt16LE(20, 6);
		dir.writeUInt16LE(0x0800, 8);
		dir.writeUInt32LE(crc, 16);
		dir.writeUInt32LE(entry.data.length, 20);
		dir.writeUInt32LE(entry.data.length, 24);
		dir.writeUInt16LE(name.length, 28);
		dir.writeUInt32LE(offset, 42);
		central.push(dir, name);
		offset += local.length + name.length + entry.data.length;
	});
	const dirSize = central.reduce((n, b) => n + b.length, 0);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(entries.length, 8);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(dirSize, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat(parts.concat(central, [end]));
}

/**
 * Opens a zip the way the real service is meant to: files only (folders skipped), no
 * nested zips, no password-protected entries, never trusting a path inside the zip
 * (only the file's own name is kept), and stopping once the unpacked size passes the
 * limit - checked while unpacking, not after.
 * @param {Buffer} buffer the zip
 * @param {number} maxUnpacked the most bytes it may unpack to
 * @param {number} maxFiles the most files it may hold
 * @returns {{entries: Array<{name: string, path: string, data: Buffer}>, error: string}} the files, or why not
 */
function unzip(buffer, maxUnpacked, maxFiles) {
	const zlib = require("zlib");
	const entries = [];
	let offset = 0;
	let unpacked = 0;
	while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
		const flags = buffer.readUInt16LE(offset + 6);
		const method = buffer.readUInt16LE(offset + 8);
		const size = buffer.readUInt32LE(offset + 18);
		const nameLength = buffer.readUInt16LE(offset + 26);
		const extraLength = buffer.readUInt16LE(offset + 28);
		const path = buffer.slice(offset + 30, offset + 30 + nameLength).toString("utf8");
		const start = offset + 30 + nameLength + extraLength;
		if (flags & 1) {
			return { entries: [], error: "password" };
		}
		if (flags & 8) {
			return { entries: [], error: "unsupported" };
		}
		const raw = buffer.slice(start, start + size);
		offset = start + size;
		if (path.endsWith("/")) {
			continue;
		}
		const data = method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, maxUnpacked - unpacked + 1) }) : raw;
		unpacked += data.length;
		if (unpacked > maxUnpacked) {
			return { entries: [], error: "tooBig" };
		}
		entries.push({ name: path.split(/[\\/]/).pop(), path, data });
		if (entries.length > maxFiles) {
			return { entries: [], error: "tooMany" };
		}
	}
	return { entries, error: "" };
}

/**
 * Reads the files from a multipart/form-data request body.
 * @param {Buffer} body the request body
 * @param {string} contentType its Content-Type header (carries the boundary)
 * @returns {Array<{name: string, data: Buffer}>} the files sent
 */
function formFiles(body, contentType) {
	const m = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType || "");
	if (!m) {
		return [];
	}
	const boundary = Buffer.from("--" + (m[1] || m[2]));
	const out = [];
	let pos = body.indexOf(boundary);
	while (pos !== -1) {
		const next = body.indexOf(boundary, pos + boundary.length);
		if (next === -1) {
			break;
		}
		const part = body.slice(pos + boundary.length + 2, next - 2);
		const headEnd = part.indexOf("\r\n\r\n");
		const head = part.slice(0, headEnd).toString("utf8");
		const name = /filename="([^"]*)"/.exec(head);
		if (name) {
			out.push({ name: name[1], data: part.slice(headEnd + 4) });
		}
		pos = next;
	}
	return out;
}

module.exports = { pdf, zip, unzip, formFiles };
