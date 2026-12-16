import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
const dir = new URL("../extension/assets/", import.meta.url);
const read = (name) => readFileSync(new URL(name, dir));
const manifest = JSON.parse(read("owl-art.json"));
const dims = (name) => {
  const b = read(name);
  assert.equal(b.subarray(1, 4).toString(), "PNG");
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};
test("all owl poses and flight frames share one square-cell master and one scale", () => {
  const [w, h] = dims(manifest.source);
  assert.equal(w / manifest.columns, h / manifest.rows);
  assert.equal(manifest.columns * manifest.rows, 24);
  assert.equal(manifest.cellSize, 128);
  assert.equal(manifest.uniformInset, 13);
  assert.deepEqual(dims("owl-sprites.png"), [
    manifest.poseSourceFrames.length * 128,
    128,
  ]);
  assert.deepEqual(dims("owl-flight.png"), [8 * 128, 128]);
  assert.equal(manifest.reductionKernel, "lanczos3");
  assert.equal(manifest.sidebar.frameSize, 104);
  for (const density of manifest.sidebar.densities) {
    const suffix = density === 1 ? "panel" : "panel-2x",
      size = 104 * density;
    assert.deepEqual(dims(`owl-sprites-${suffix}.png`), [
      manifest.poseSourceFrames.length * size,
      size,
    ]);
    assert.deepEqual(dims(`owl-flight-${suffix}.png`), [8 * size, size]);
  }
  for (const i of [
    ...manifest.poseSourceFrames,
    ...manifest.flightSourceFrames,
  ])
    assert.ok(i >= 0 && i < 24);
  assert.equal(
    existsSync(new URL("source/owl-poses-source.png", dir)),
    false,
    "Legacy owl atlases are not mixed into the set",
  );
});
test("paired working, greeting and outcome poses all have real atlas slots", () => {
  for (const name of ["work", "wave", "happy", "sad", "puzzled", "watch"]) {
    const slots = manifest.groups[name];
    assert.equal(slots.length, 2);
    assert.notEqual(slots[0], slots[1]);
    for (const i of slots) assert.ok(i < manifest.poseSourceFrames.length);
  }
});
test("every embedded frame decodes to exactly one canvas without external image loading", () => {
  const driver = readFileSync(
    new URL("../extension/driver.js", import.meta.url),
    "utf8",
  );
  const source = driver.slice(
    driver.indexOf("  // OWL_ART_BEGIN"),
    driver.indexOf("  // OWL_ART_END"),
  );
  const art = JSON.parse(
    source.slice(source.indexOf("=") + 1, source.lastIndexOf(";")).trim(),
  );
  assert.equal(art.version, 2);
  const colors = Buffer.from(art.palette, "base64").length / 4;
  for (const frame of [...art.sprites, ...art.flight]) {
    const bytes = Buffer.from(frame, "base64"),
      step = art.indexBytes + 2;
    assert.equal(bytes.length % step, 0);
    let count = 0;
    for (let i = 0; i < bytes.length; i += step) {
      const color =
        art.indexBytes === 4 ? bytes.readUInt32LE(i) : bytes.readUInt16LE(i);
      assert.ok(color < colors);
      count += bytes.readUInt16LE(i + art.indexBytes);
    }
    assert.equal(count, art.size * art.size);
  }
});
