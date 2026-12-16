// Import one cohesive owl master. This packer never draws a character part.
const sharp = require("sharp"),
  fs = require("node:fs"),
  path = require("node:path");
const root = path.resolve(__dirname, ".."),
  assets = path.join(root, "extension/assets"),
  N = 128;
async function grid(
  name,
  cols,
  rows,
  inset = 0,
  size = N,
  kernel = "lanczos3",
) {
  const source = path.join(assets, "source", name),
    m = await sharp(source).metadata(),
    frames = [];
  for (let i = 0; i < cols * rows; i++) {
    const l = Math.round(((i % cols) * m.width) / cols),
      t = Math.round((Math.floor(i / cols) * m.height) / rows);
    const r = Math.round((((i % cols) + 1) * m.width) / cols),
      b = Math.round(((Math.floor(i / cols) + 1) * m.height) / rows);
    // One scale and inset across the entire sheet: never fit wings/poses independently.
    let image = sharp(source)
      .extract({ left: l, top: t, width: r - l, height: b - t })
      .resize(size - 2 * inset, size - 2 * inset, { kernel })
      .ensureAlpha();
    if (inset)
      image = image.extend({
        left: inset,
        right: inset,
        top: inset,
        bottom: inset,
        background: "#00000000",
      });
    frames.push(await image.raw().toBuffer());
  }
  return frames;
}
async function atlas(frames, name, size = N) {
  await sharp({
    create: {
      width: size * frames.length,
      height: size,
      channels: 4,
      background: "#00000000",
    },
  })
    .composite(
      frames.map((input, i) => ({
        input,
        raw: { width: size, height: size, channels: 4 },
        left: i * size,
        top: 0,
      })),
    )
    .png()
    .toFile(path.join(assets, name));
}
(async () => {
  const master = await grid("owl-master-source.png", 4, 6, 13);
  const map = [
    0, 1, 2, 16, 18, 20, 3, 6, 8, 10, 10, 12, 14, 4, 7, 9, 11, 13, 15, 5,
  ];
  const sprites = map.map((i) => master[i]),
    flight = master.slice(16, 24);
  await atlas(sprites, "owl-sprites.png");
  await atlas(flight, "owl-flight.png");
  // Export directly from the master at CSS size and 2x density. Never reduce
  // an already-reduced sprite with nearest-neighbor sampling a second time.
  for (const density of [1, 2]) {
    const size = 104 * density,
      inset = 11 * density;
    const native = await grid("owl-master-source.png", 4, 6, inset, size);
    const suffix = density === 1 ? "panel" : "panel-2x";
    await atlas(
      map.map((i) => native[i]),
      "owl-sprites-" + suffix + ".png",
      size,
    );
    await atlas(native.slice(16, 24), "owl-flight-" + suffix + ".png", size);
  }
  const decor = await grid("decor-source.png", 5, 1, 0, N, "nearest");
  await atlas(decor.slice(1), "worm-sprites.png");
  await sharp(decor[0], { raw: { width: N, height: N, channels: 4 } })
    .trim({ threshold: 16 })
    .resize(256, 128, {
      fit: "contain",
      kernel: "nearest",
      background: "#00000000",
    })
    .png()
    .toFile(path.join(assets, "owl-nest.png"));
  const idle = master[0];
  let l = N,
    t = N,
    r = 0,
    b = 0;
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++)
      if (idle[(y * N + x) * 4 + 3] > 100) {
        l = Math.min(l, x);
        r = Math.max(r, x);
        t = Math.min(t, y);
        b = Math.max(b, y);
      }
  const icon = await sharp(idle, { raw: { width: N, height: N, channels: 4 } })
    .extract({ left: l, top: t, width: r - l + 1, height: b - t + 1 })
    .resize(128, 128, {
      fit: "contain",
      kernel: "nearest",
      background: "#00000000",
    })
    .png()
    .toBuffer();
  fs.writeFileSync(path.join(assets, "owl.png"), icon);
  for (const n of [16, 32, 48, 128])
    await sharp(icon)
      .resize(n, n, { kernel: "lanczos3" })
      .png()
      .toFile(path.join(root, `extension/icons/${n}.png`));
  const colors = [],
    lookup = new Map();
  const keyAt = (pixels, i) =>
    pixels[i + 3] === 0
      ? "00000000"
      : pixels.subarray(i, i + 4).toString("hex");
  for (const pixels of [...sprites, ...flight])
    for (let i = 0; i < pixels.length; i += 4) {
      const key = keyAt(pixels, i);
      if (!lookup.has(key)) {
        lookup.set(key, colors.length);
        colors.push(key);
      }
    }
  const indexBytes = colors.length > 65535 ? 4 : 2;
  function encode(pixels) {
    const runs = [];
    let previous = -1,
      count = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const color = lookup.get(keyAt(pixels, i));
      if (color === previous && count < 65535) count++;
      else {
        if (count) runs.push([previous, count]);
        previous = color;
        count = 1;
      }
    }
    if (count) runs.push([previous, count]);
    const bytes = Buffer.alloc(runs.length * (indexBytes + 2));
    runs.forEach(([color, count], i) => {
      const o = i * (indexBytes + 2);
      if (indexBytes === 4) bytes.writeUInt32LE(color, o);
      else bytes.writeUInt16LE(color, o);
      bytes.writeUInt16LE(count, o + indexBytes);
    });
    return bytes.toString("base64");
  }
  const art = {
    version: 2,
    size: N,
    indexBytes,
    palette: Buffer.from(colors.join(""), "hex").toString("base64"),
    sprites: sprites.map(encode),
    flight: flight.map(encode),
  };
  const driverFile = path.join(root, "extension/driver.js");
  let driver = fs.readFileSync(driverFile, "utf8");
  driver = driver.replace(
    /  \/\/ OWL_ART_BEGIN[\s\S]*?  \/\/ OWL_ART_END/,
    "  // OWL_ART_BEGIN\n  const owlPixelArt = " +
      JSON.stringify(art) +
      ";\n  // OWL_ART_END",
  );
  fs.writeFileSync(driverFile, driver);
  const manifest = {
    version: 2,
    source: "source/owl-master-source.png",
    columns: 4,
    rows: 6,
    cellSize: N,
    uniformInset: 13,
    reductionKernel: "lanczos3",
    sidebar: {
      frameSize: 104,
      inset: 11,
      densities: [1, 2],
      imageRendering: "auto",
    },
    poseSourceFrames: map,
    flightSourceFrames: [16, 17, 18, 19, 20, 21, 22, 23],
    groups: {
      idle: [0, 1],
      sleep: [2],
      think: [6],
      work: [7, 14],
      wave: [8, 15],
      happy: [10, 16],
      sad: [11, 17],
      puzzled: [12, 18],
      watch: [13, 19],
    },
  };
  fs.writeFileSync(
    path.join(assets, "owl-art.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  console.log(
    `Packed one 24-frame master: ${sprites.length} pose slots + 8 flight frames; uniform scale, ${colors.length} RGBA colors.`,
  );
})();
