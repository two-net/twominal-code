// PDFs that are made up, for the tests of the PDF viewer (src/workbench/pdf/)
// and for `npm run features`. They are written here as text, object by object,
// so everything that a check looks at can be read in this file.

import { createHash } from "node:crypto";

const WIDTH = 612;
const HEIGHT = 792;

/** 16 × 16 pixels of red, as JPEG 2000: a program in WebAssembly decodes it. */
const RED = "/0//UQAvAAAAAAAQAAAAEAAAAAAAAAAAAAAAEAAAABAAAAAAAAAAAAADBwEBBwEBBwEB/1IADAAAAAEBBQQEAAD/XAAjIncedup26na8bwBvAG7iZ0xnTGdkUANQA1BFV9JX0ldh/2QAEQABS2FrYWR1LXY1LjIuMf+QAAoAAAAAAC0AAf+Tx94ECJHD5gQJpc/gDAMhNICAgICAgICAgICAgICAgP/Z";

const latin = (text) => Buffer.from(text, "latin1");
const utf16 = (text) => Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, "utf16le").swap16()]);
/** A text in a dictionary, in the shortest way that can write it. */
const textBytes = (text) => (/^[\x20-\x7e]*$/.test(text) ? latin(text) : utf16(text));
const hex = (bytes) => `<${Buffer.from(bytes).toString("hex")}>`;

// ---- Encryption: the standard way with 128 bits (PDF 1.7, 7.6.3) ----

const PAD = Buffer.from("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a", "hex");
const md5 = (...parts) => parts.reduce((hash, part) => hash.update(part), createHash("md5")).digest();
/** RC4. Node.js does not have it any more. */
function cipher(key, bytes) {
  const s = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  let [i, j] = [0, 0];
  return Buffer.from(bytes).map((byte) => {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
    return byte ^ s[(s[i] + s[j]) & 255];
  });
}
const twentyTimes = (key, bytes) => Array.from({ length: 20 }, (_, i) => i).reduce((now, i) => cipher(key.map((byte) => byte ^ i), now), bytes);
const often = (bytes) => Array.from({ length: 50 }).reduce((now) => md5(now), bytes);

function encryption(password, permissions, id) {
  const padded = (text) => Buffer.concat([latin(text), PAD]).subarray(0, 32);
  const P = Buffer.alloc(4);
  P.writeInt32LE(permissions);
  const owner = twentyTimes(often(md5(padded("owner"))), padded(password));
  const key = often(md5(padded(password), owner, P, id));
  const user = Buffer.concat([twentyTimes(key, md5(PAD, id)), Buffer.alloc(16)]);
  return {
    dictionary: `<< /Filter /Standard /V 2 /R 3 /Length 128 /P ${permissions} /O ${hex(owner)} /U ${hex(user)} >>`,
    encrypt(number, bytes) {
      return cipher(md5(key, Buffer.from([number & 255, (number >> 8) & 255, (number >> 16) & 255, 0, 0])), bytes);
    },
  };
}

/** Everything is allowed but to change the file, to add notes and to fill in fields. */
const NO_FILLING = -4 & ~(1 << 3) & ~(1 << 5) & ~(1 << 8) & ~(1 << 10);

// ---- The file ----

/**
 * What can be in it:
 *   pages       the lines of text on each page
 *   outline     titles with the page that they lead to, and what is below them
 *   links       on the first page, to the second one, to the web, and one that would start a program
 *   form        fields of every kind, on the first page: see FIELDS
 *   calculated  one of the fields has a sum, by a script
 *   signed      somebody has signed it, by the looks of it
 *   exotic      Chinese text and symbols in fonts that are not in the file, and a picture in JPEG 2000
 *   password    it opens only with that
 *   noFilling   it says that its fields may not be filled in
 */
export function makePdf({ pages = [["Hello"]], outline = [], links = false, form = false, calculated = false, signed = false, exotic = false, password = "", noFilling = false } = {}) {
  const id = md5("twominal");
  const secret = password || noFilling ? encryption(password, noFilling ? NO_FILLING : -4, id) : undefined;
  /** Each writes itself, given what writes a text. */
  const objects = [];
  const add = (write) => objects.push(typeof write === "string" ? () => write : write);
  const reserve = () => objects.push(undefined);
  const stream = (dictionary, content) => {
    const number = reserve();
    const bytes = secret ? secret.encrypt(number, latin(content)) : latin(content);
    objects[number - 1] = () => `<< ${dictionary} /Length ${bytes.length} >>\nstream\n${bytes.toString("latin1")}\nendstream`;
    return number;
  };
  const look = (width, height, content, resources = "") => stream(`/Type /XObject /Subtype /Form /BBox [0 0 ${width} ${height}] /Resources << ${resources} >>`, content);

  const catalog = reserve();
  const tree = reserve();
  const helvetica = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const fonts = [`/F1 ${helvetica} 0 R`];
  const pictures = [];
  if (exotic) {
    const song = add((text) => `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry ${text("Adobe")} /Ordering ${text("GB1")} /Supplement 4 >> /DW 1000 /FontDescriptor << /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [-25 -254 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >> >>`);
    fonts.push(`/F2 ${add(`<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [${song} 0 R] >>`)} 0 R`);
    fonts.push(`/F3 ${add("<< /Type /Font /Subtype /Type1 /BaseFont /Symbol >>")} 0 R`, `/F4 ${add("<< /Type /Font /Subtype /Type1 /BaseFont /ZapfDingbats >>")} 0 R`);
    pictures.push(`/Red ${stream("/Type /XObject /Subtype /Image /Width 16 /Height 16 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /JPXDecode", Buffer.from(RED, "base64").toString("latin1"))} 0 R`);
  }
  const numbers = pages.map(() => reserve());

  const annotations = [];
  const place = ([x, y, width, height]) => `/Rect [${x} ${y} ${x + width} ${y + height}] /P ${numbers[0]} 0 R /F 4`;
  if (links) {
    const link = (at, action) => annotations.push(add((text) => `<< /Type /Annot /Subtype /Link ${place(at)} /Border [0 0 0] ${action(text)} >>`));
    link([72, 60, 100, 20], () => `/Dest [${numbers[1] ?? numbers[0]} 0 R /XYZ 0 ${HEIGHT} 0]`);
    link([200, 60, 100, 20], (text) => `/A << /S /URI /URI ${text("https://example.com/a?b=c")} >>`);
    link([330, 60, 100, 20], (text) => `/A << /S /Launch /F ${text("/bin/sh")} >>`);
  }

  // ---- The form ----

  const fields = [];
  let order = "";
  if (form) {
    const font = "/DA (/F1 12 Tf 0 g)";
    const write = (text) => look(200, 20, `/Tx BMC q BT /F1 12 Tf 0 g 2 6 Td (${text}) Tj ET Q EMC`, `/Font << /F1 ${helvetica} 0 R >>`);
    const da = (text) => font.replace("(/F1 12 Tf 0 g)", text("/F1 12 Tf 0 g"));
    const field = (write) => {
      const number = add(write);
      fields.push(number);
      return number;
    };
    const widget = (at) => `/Type /Annot /Subtype /Widget ${place(at)} /MK << /BC [0] >>`;
    const old = write("Old name");
    annotations.push(field((text) => `<< ${widget([72, 600, 200, 20])} /FT /Tx /T ${text("name")} /V ${text("Old name")} ${da(text)} /AP << /N ${old} 0 R >> >>`));
    // One field in two places.
    const twice = reserve();
    fields.push(twice);
    const kids = [560, 530].map((y) => add((text) => `<< ${widget([72, y, 200, 20])} /Parent ${twice} 0 R ${da(text)} >>`));
    objects[twice - 1] = (text) => `<< /FT /Tx /T ${text("twice")} /V ${text("")} /Kids [${kids.map((kid) => `${kid} 0 R`).join(" ")}] >>`;
    annotations.push(...kids);
    annotations.push(field((text) => `<< ${widget([72, 440, 200, 60])} /FT /Tx /Ff 4096 /T ${text("notes")} /V ${text("")} ${da(text)} >>`));
    const mark = look(16, 16, "q 0 g 3 3 10 10 re f Q");
    const none = look(16, 16, "q Q");
    annotations.push(field((text) => `<< ${widget([72, 410, 16, 16])} /FT /Btn /T ${text("agree")} /V /Off /AS /Off /AP << /N << /Yes ${mark} 0 R /Off ${none} 0 R >> >> >>`));
    const colour = reserve();
    fields.push(colour);
    const choices = ["Red", "Blue"].map((name, i) => add(`<< ${widget([72 + 40 * i, 380, 16, 16])} /Parent ${colour} 0 R /AS ${i ? "/Off" : "/Red"} /AP << /N << /${name} ${mark} 0 R /Off ${none} 0 R >> >> >>`));
    objects[colour - 1] = (text) => `<< /FT /Btn /Ff 49152 /T ${text("colour")} /V /Red /Kids [${choices.map((kid) => `${kid} 0 R`).join(" ")}] >>`;
    annotations.push(...choices);
    annotations.push(field((text) => `<< ${widget([72, 340, 200, 20])} /FT /Ch /Ff 131072 /T ${text("size")} /V ${text("S")} /Opt [${["S", "M", "L"].map(text).join(" ")}] ${da(text)} >>`));
    annotations.push(field((text) => `<< ${widget([72, 260, 200, 60])} /FT /Ch /Ff 2097152 /T ${text("tags")} /Opt [${["a", "b", "c"].map(text).join(" ")}] ${da(text)} >>`));
    if (calculated) {
      const sum = field((text) => `<< ${widget([72, 220, 200, 20])} /FT /Tx /T ${text("sum")} /V ${text("")} ${da(text)} /AA << /C << /S /JavaScript /JS ${text('event.value = "calculated";')} >> >> >>`);
      annotations.push(sum);
      order = `/CO [${sum} 0 R]`;
    }
  }
  if (signed) {
    const signature = add((text) => `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0 100 200 100] /Contents ${hex(Buffer.alloc(32))} /Name ${text("Somebody")} >>`);
    const field = add((text) => `<< /Type /Annot /Subtype /Widget ${place([400, 100, 100, 40])} /FT /Sig /T ${text("signature")} /V ${signature} 0 R >>`);
    fields.push(field);
    annotations.push(field);
  }
  const acroForm = fields.length ? `/AcroForm << /Fields [${fields.map((one) => `${one} 0 R`).join(" ")}] /DR << /Font << /F1 ${helvetica} 0 R >> >> ${order} ${signed ? "/SigFlags 3" : ""} >>` : "";

  // ---- Pages and outline ----

  const escaped = (text) => text.replace(/[\\()]/g, "\\$&");
  pages.forEach((lines, i) => {
    const text = ["BT /F1 12 Tf 72 720 Td 16 TL", ...lines.map((line) => `(${escaped(line)}) Tj T*`), "ET"];
    if (exotic && !i) text.push(`BT /F2 24 Tf 72 300 Td ${hex(Buffer.from("你好", "utf16le").swap16())} Tj ET`, "BT /F3 24 Tf 72 250 Td (abg) Tj /F4 24 Tf 72 0 Td (4) Tj ET", "q 100 0 0 100 300 300 cm /Red Do Q");
    const content = stream("", text.join("\n"));
    const own = !i && annotations.length ? `/Annots [${annotations.map((one) => `${one} 0 R`).join(" ")}]` : "";
    objects[numbers[i] - 1] = () => `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${WIDTH} ${HEIGHT}] /Resources << /Font << ${fonts.join(" ")} >> /XObject << ${i ? "" : pictures.join(" ")} >> >> /Contents ${content} 0 R ${own} >>`;
  });
  objects[tree - 1] = () => `<< /Type /Pages /Count ${pages.length} /Kids [${numbers.map((one) => `${one} 0 R`).join(" ")}] >>`;
  /** The items of one level: the numbers of the first and the last one. */
  const level = (items, parent) => {
    const own = items.map(() => reserve());
    items.forEach(({ title, page, below = [] }, i) => {
      const [first, last] = below.length ? level(below, own[i]) : [];
      objects[own[i] - 1] = (text) => `<< /Title ${text(title)} /Parent ${parent} 0 R /Dest [${numbers[page - 1]} 0 R /XYZ 0 ${HEIGHT} 0] ${i ? `/Prev ${own[i - 1]} 0 R` : ""} ${own[i + 1] ? `/Next ${own[i + 1]} 0 R` : ""} ${first ? `/First ${first} 0 R /Last ${last} 0 R /Count ${below.length}` : ""} >>`;
    });
    return [own[0], own.at(-1)];
  };
  let outlines = "";
  if (outline.length) {
    const root = reserve();
    const [first, last] = level(outline, root);
    objects[root - 1] = () => `<< /Type /Outlines /First ${first} 0 R /Last ${last} 0 R /Count ${outline.length} >>`;
    outlines = `/Outlines ${root} 0 R`;
  }
  objects[catalog - 1] = () => `<< /Type /Catalog /Pages ${tree} 0 R ${outlines} ${acroForm} >>`;

  // ---- All of it ----

  const out = ["%PDF-1.7\n%\xe2\xe3\xcf\xd3\n"];
  let size = out[0].length;
  const starts = objects.map((write, i) => {
    const text = (value) => hex(secret ? secret.encrypt(i + 1, textBytes(value)) : textBytes(value));
    const object = `${i + 1} 0 obj\n${write(text)}\nendobj\n`;
    out.push(object);
    size += object.length;
    return size - object.length;
  });
  let protection = "";
  if (secret) {
    starts.push(size);
    out.push(`${starts.length} 0 obj\n${secret.dictionary}\nendobj\n`);
    size += out.at(-1).length;
    protection = `/Encrypt ${starts.length} 0 R`;
  }
  out.push(`xref\n0 ${starts.length + 1}\n0000000000 65535 f \n${starts.map((start) => `${String(start).padStart(10, "0")} 00000 n \n`).join("")}`);
  out.push(`trailer\n<< /Size ${starts.length + 1} /Root ${catalog} 0 R ${protection} /ID [${hex(id)} ${hex(id)}] >>\nstartxref\n${size}\n%%EOF\n`);
  return new Uint8Array(latin(out.join("")));
}
