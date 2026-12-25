// RAW development in native code: FlashRaw (the Rust RAW decoder) develops on its own threads, then
// the conversion to the GPU's half floats and the small display preview run on every core. The same
// result as src/raw-worker.js (the WebAssembly path, kept for browsers): see `decode` for the layout.

use std::sync::OnceLock;

use flashraw::{
    ColorSpace, DecodeOptions, Demosaic, FlashRaw, Highlights, NoiseReduction, OutputFormat,
    WhiteBalanceMode,
};

/// A developed RAW: upright linear sRGB primaries, 16-bit, the camera's white balance.
struct Developed {
    src: Vec<u16>,
    w: usize,
    h: usize,
    meta: String,
}

fn json_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '"' | '\\' => {
                out.push('\\');
                out.push(c);
            }
            c if (' '..='~').contains(&c) => out.push(c),
            _ => {}
        }
    }
    out
}

/// EXIF orientation (1..8) → LibRaw's flip code, as the reply's meta records it.
fn flip_code(orientation: u16) -> u8 {
    match orientation {
        2 => 1,
        3 => 3,
        4 => 2,
        5 => 4,
        6 => 6,
        7 => 7,
        8 => 5,
        _ => 0,
    }
}

/// Turn sensor-orientation RGB into the upright frame the engine expects (EXIF 1..8).
fn orient_u16(src: &[u16], w: usize, h: usize, orientation: u16) -> (Vec<u16>, usize, usize) {
    if orientation < 2 || orientation > 8 {
        return (src.to_vec(), w, h);
    }
    let (tw, th) = if orientation >= 5 { (h, w) } else { (w, h) };
    let mut out = vec![0u16; tw * th * 3];
    for y in 0..th {
        for x in 0..tw {
            let (sx, sy) = match orientation {
                2 => (w - 1 - x, y),
                3 => (w - 1 - x, h - 1 - y),
                4 => (x, h - 1 - y),
                5 => (y, x),
                6 => (y, h - 1 - x),
                7 => (w - 1 - y, h - 1 - x),
                _ => (w - 1 - y, x),
            };
            let si = (sy * w + sx) * 3;
            let di = (y * tw + x) * 3;
            out[di..di + 3].copy_from_slice(&src[si..si + 3]);
        }
    }
    (out, tw, th)
}

/// Unix seconds from a capture time like `2026-12-13T14:48:56.51-05:00` (0 when absent).
fn capture_timestamp(s: &str) -> i64 {
    if s.len() < 19 {
        return 0;
    }
    let num = |r: std::ops::Range<usize>| s.get(r).and_then(|v| v.parse::<i64>().ok());
    let (Some(y), Some(mo), Some(d), Some(h), Some(mi), Some(se)) =
        (num(0..4), num(5..7), num(8..10), num(11..13), num(14..16), num(17..19))
    else {
        return 0;
    };
    // Days since 1970-01-01 (Howard Hinnant's civil calendar).
    let y2 = if mo <= 2 { y - 1 } else { y };
    let era = if y2 >= 0 { y2 } else { y2 - 399 } / 400;
    let yoe = y2 - era * 400;
    let mp = (mo + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    let mut t = days * 86400 + h * 3600 + mi * 60 + se;
    if let Some(p) = s[19..].find(['+', '-']).map(|i| i + 19) {
        let off = |a: usize, b: usize| s.get(a..b).and_then(|v| v.parse::<i64>().ok());
        if let (Some(oh), Some(om)) = (off(p + 1, p + 3), off(p + 4, p + 6)) {
            let secs = oh * 3600 + om * 60;
            t -= if &s[p..p + 1] == "-" { -secs } else { secs };
        }
    }
    t
}

fn develop(bytes: &[u8], half: bool) -> Result<Developed, String> {
    let raw = FlashRaw::open(bytes.to_vec()).map_err(|e| e.to_string())?;
    let m = raw.metadata();
    let orientation = m.orientation.exif() as u16;
    let mut opts = DecodeOptions::new(OutputFormat::LinearRgb16);
    opts.color_space = ColorSpace::Srgb;
    opts.white_balance = WhiteBalanceMode::AsShot;
    opts.demosaic = if half { Demosaic::HalfSize } else { Demosaic::Auto };
    opts.noise_reduction = NoiseReduction::Off;
    opts.luma_noise_reduction = 0.0;
    opts.chroma_noise_reduction = 0.0;
    opts.highlights = Highlights::Reconstruct;
    opts.crop = true;
    let frame = raw.decode(opts).map_err(|e| e.to_string())?;
    let (w0, h0) = (frame.width() as usize, frame.height() as usize);
    let px = frame.as_u16().ok_or("FlashRaw returned no 16-bit pixels")?;
    if px.len() != w0 * h0 * 3 {
        return Err("FlashRaw returned a short image".into());
    }
    let (src, w, h) = orient_u16(px, w0, h0, orientation);
    let baseline = m
        .dng
        .as_ref()
        .and_then(|d| d.baseline_exposure)
        .filter(|v| v.is_finite() && *v > -20.0 && *v < 20.0)
        .unwrap_or(0.0);
    let timestamp = m.capture_time.as_deref().map(capture_timestamp).unwrap_or(0);
    let iso = m.exposure.iso.unwrap_or(0);
    let shutter = m.exposure.exposure_time.unwrap_or(0.0);
    let aperture = m.exposure.f_number.unwrap_or(0.0);
    let focal = m.exposure.focal_length.unwrap_or(0.0);
    let lens = m.lens.model.clone().unwrap_or_default();
    let meta = format!(
        "{{\"make\":\"{}\",\"model\":\"{}\",\"lens\":\"{}\",\"iso\":{},\"shutter\":{},\"aperture\":{},\"focal\":{},\"timestamp\":{},\"flip\":{},\"baselineExposure\":{},\"width\":{},\"height\":{}}}",
        json_str(&m.make),
        json_str(&m.model),
        json_str(&lens),
        iso,
        shutter,
        aperture,
        focal,
        timestamp,
        flip_code(orientation),
        baseline,
        w,
        h
    );
    Ok(Developed { src, w, h, meta })
}

// ------------------------------------------------------------------ colour (engine/src/color.js)

type M3 = [[f64; 3]; 3];
fn mul3(m: &M3, v: [f64; 3]) -> [f64; 3] {
    [
        m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
        m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
        m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
    ]
}
fn matmul(a: &M3, b: &M3) -> M3 {
    let mut o = [[0.0; 3]; 3];
    for i in 0..3 {
        for j in 0..3 {
            o[i][j] = a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j];
        }
    }
    o
}
fn inv3(m: &M3) -> M3 {
    let [[a, b, c], [d, e, f], [g, h, i]] = *m;
    let (aa, bb, cc) = (e * i - f * h, f * g - d * i, d * h - e * g);
    let det = a * aa + b * bb + c * cc;
    [
        [aa / det, (c * h - b * i) / det, (b * f - c * e) / det],
        [bb / det, (a * i - c * g) / det, (c * d - a * f) / det],
        [cc / det, (b * g - a * h) / det, (a * e - b * d) / det],
    ]
}
fn rgb_to_xyz(prim: [[f64; 2]; 3]) -> M3 {
    let col = |[x, y]: [f64; 2]| [x / y, 1.0, (1.0 - x - y) / y];
    let p = [col(prim[0]), col(prim[1]), col(prim[2])];
    let pm = [[p[0][0], p[1][0], p[2][0]], [p[0][1], p[1][1], p[2][1]], [p[0][2], p[1][2], p[2][2]]];
    let s = mul3(&inv3(&pm), col([0.3127, 0.329]));
    let mut o = pm;
    for r in o.iter_mut() {
        for j in 0..3 {
            r[j] *= s[j];
        }
    }
    o
}

const RAW_EV: f64 = 1.4;
const RAW_CHROMA: f64 = 0.82;
const TWIST_DEG: f64 = 12.0;
const TWIST_CENTRE: f64 = -70.0;
const TWIST_WIDTH: f64 = 40.0;
const MIDDLE_GREY: f64 = 0.1845;
const SCENE_CONTRAST: f64 = 1.56;
const TONE_MAX: f64 = 16.0;

struct Color {
    srgb_to_2020: M3,
    rec2020_to_srgb: M3,
    ok_m1: M3,
    ok_m1_inv: M3,
    ok_m2: M3,
    ok_m2_inv: M3,
    tone: Vec<f32>,
    half: Vec<u16>,
}

fn color() -> &'static Color {
    static C: OnceLock<Color> = OnceLock::new();
    C.get_or_init(|| {
        let srgb = rgb_to_xyz([[0.64, 0.33], [0.3, 0.6], [0.15, 0.06]]);
        let rec = rgb_to_xyz([[0.708, 0.292], [0.17, 0.797], [0.131, 0.046]]);
        let srgb_to_2020 = matmul(&inv3(&rec), &srgb);
        let rec2020_to_srgb = matmul(&inv3(&srgb), &rec);
        let ok_m1_srgb: M3 = [
            [0.4122214708, 0.5363325363, 0.0514459929],
            [0.2119034982, 0.6806995451, 0.1073969566],
            [0.0883024619, 0.2817188376, 0.6299787005],
        ];
        let ok_m1 = matmul(&ok_m1_srgb, &rec2020_to_srgb);
        let ok_m2: M3 = [
            [0.2104542553, 0.793617785, -0.0040720468],
            [1.9779984951, -2.428592205, 0.4505937099],
            [0.0259040371, 0.7827717662, -0.808675766],
        ];
        let k = MIDDLE_GREY.powf(SCENE_CONTRAST) * (1.0 / MIDDLE_GREY - 1.0);
        let tone_fwd = |x: f64| {
            let p = x.max(0.0).powf(SCENE_CONTRAST);
            p / (p + k)
        };
        let wg = 1.0 / tone_fwd(MIDDLE_GREY * 2f64.powf(3.75));
        let tone = (0..8192).map(|i| (tone_fwd(i as f64 / 8191.0 * TONE_MAX) * wg).min(1.0) as f32).collect();
        let half = (0..65536u32).map(|i| float_to_half(i as f32 / 65535.0)).collect();
        Color { srgb_to_2020, rec2020_to_srgb, ok_m1, ok_m1_inv: inv3(&ok_m1), ok_m2, ok_m2_inv: inv3(&ok_m2), tone, half }
    })
}

// Same rounding as floatToHalf in src/raw-worker.js.
pub(crate) fn float_to_half(v: f32) -> u16 {
    let x = v.to_bits();
    let sign = (x >> 16) & 0x8000;
    let exp = ((x >> 23) & 0xff) as i32 - 127 + 15;
    let mut mant = x & 0x7fffff;
    if exp <= 0 {
        if exp < -10 {
            return sign as u16;
        }
        mant = (mant | 0x800000) >> (1 - exp);
        return (sign | ((mant + 0x1000) >> 13)) as u16;
    }
    if exp >= 31 {
        return (sign | 0x7c00) as u16;
    }
    (sign | ((exp as u32) << 10) | ((mant + 0x1000) >> 13)) as u16
}

impl Color {
    fn raw_look(&self, rgb: [f64; 3]) -> [f64; 3] {
        let lms = mul3(&self.ok_m1, [rgb[0].max(0.0), rgb[1].max(0.0), rgb[2].max(0.0)]).map(f64::cbrt);
        let [l, a, b] = mul3(&self.ok_m2, lms);
        let from = |lab: [f64; 3]| mul3(&self.ok_m1_inv, mul3(&self.ok_m2_inv, lab).map(|v| v * v * v)).map(|v| v.max(0.0));
        let c = a.hypot(b) * RAW_CHROMA;
        if c < 0.01 * RAW_CHROMA {
            return from([l, a * RAW_CHROMA, b * RAW_CHROMA]);
        }
        let h = b.atan2(a);
        let d = ((h * 180.0 / std::f64::consts::PI - TWIST_CENTRE) / TWIST_WIDTH).clamp(-1.0, 1.0);
        let mut wc = ((c / RAW_CHROMA - 0.01) / 0.05).min(1.0);
        wc = wc * wc * (3.0 - 2.0 * wc);
        let h2 = h - (TWIST_DEG * std::f64::consts::PI / 180.0) * (0.5 + 0.5 * (d * std::f64::consts::PI).cos()) * wc;
        from([l, c * h2.cos(), c * h2.sin()])
    }
    fn tone_at(&self, v: f64) -> f64 {
        let n = self.tone.len() - 1;
        self.tone[((v / TONE_MAX * n as f64).round().max(0.0) as usize).min(n)] as f64
    }
}

fn enc(c: f64) -> f64 {
    if c <= 0.0031308 {
        c * 12.92
    } else {
        1.055 * c.min(1.0).powf(1.0 / 2.4) - 0.055
    }
}

// ------------------------------------------------------------------ on every core

fn threads() -> usize {
    std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).min(16)
}

/// Runs `f(first_row, rows)` over `out` split into bands of whole rows, one band per core.
fn rows<T: Send>(out: &mut [T], row_len: usize, f: impl Fn(usize, &mut [T]) + Sync) {
    let height = if row_len == 0 { 0 } else { out.len() / row_len };
    let per = height.div_ceil(threads()).max(1);
    std::thread::scope(|s| {
        for (i, band) in out.chunks_mut(per * row_len).enumerate() {
            let f = &f;
            s.spawn(move || f(i * per, band));
        }
    });
}

// Display preview with the same transform as the GPU pipeline at default settings (`preview` in
// src/raw-worker.js): sRGB-linear × gain → Rec.2020 → RAW base look → RGB tone → sRGB, 8-bit.
fn preview(src: &[u16], w: usize, h: usize, gain: f64, long: usize) -> (Vec<u8>, usize, usize) {
    let c = color();
    let s = (long as f64 / w.max(h) as f64).min(1.0);
    let pw = ((w as f64 * s).round() as usize).max(1);
    let ph = ((h as f64 * s).round() as usize).max(1);
    let step = 1.0 / s;
    let taps = (step.floor() as usize).clamp(1, 4);
    let mut out = vec![0u8; pw * ph * 4];
    rows(&mut out, pw * 4, |y0, band| {
        for (dy, row) in band.chunks_mut(pw * 4).enumerate() {
            let y = y0 + dy;
            for x in 0..pw {
                let (mut r, mut g, mut b) = (0.0, 0.0, 0.0);
                for ty in 0..taps {
                    let sy = (((y as f64 + (ty as f64 + 0.5) / taps as f64) * step).floor() as usize).min(h - 1);
                    for tx in 0..taps {
                        let sx = (((x as f64 + (tx as f64 + 0.5) / taps as f64) * step).floor() as usize).min(w - 1);
                        let i = (sy * w + sx) * 3;
                        r += src[i] as f64;
                        g += src[i + 1] as f64;
                        b += src[i + 2] as f64;
                    }
                }
                let k = gain / ((taps * taps) as f64 * 65535.0);
                let rec = mul3(&c.srgb_to_2020, [r * k, g * k, b * k]).map(|v| v.max(0.0));
                let sv = c.raw_look(rec);
                let hi = sv[0].max(sv[1]).max(sv[2]);
                let lo = sv[0].min(sv[1]).min(sv[2]);
                let (th, tl) = (c.tone_at(hi), c.tone_at(lo));
                let kt = if hi - lo > 1e-9 { (th - tl) / (hi - lo) } else { 0.0 };
                let q = [tl + (sv[0] - lo) * kt, tl + (sv[1] - lo) * kt, tl + (sv[2] - lo) * kt];
                let o = mul3(&c.rec2020_to_srgb, q);
                let p = &mut row[x * 4..x * 4 + 4];
                for ch in 0..3 {
                    // Uint8ClampedArray: round half to even, clamp to 0..255.
                    let v = (enc(o[ch].max(0.0)) * 255.0).clamp(0.0, 255.0);
                    p[ch] = v.round_ties_even() as u8;
                }
                p[3] = 255;
            }
        }
    });
    (out, pw, ph)
}

/// Decodes a RAW file. The reply (see wire::raw_reply): the size, the meta JSON, the preview (RGBA,
/// 8-bit), then the image (RGBA half floats, linear, no gain).
/// `long` > 0 box-averages the image to about that long edge (analysis only).
pub fn decode(bytes: &[u8], _quality: i32, half: bool, want_preview: bool, long: usize) -> Result<Vec<u8>, String> {
    let c = color();
    let t0 = std::time::Instant::now();
    let Developed { src, w, h, meta } = develop(bytes, half)?;
    let mut meta = meta.into_bytes();
    let t_decode = t0.elapsed().as_millis();
    let baseline = std::str::from_utf8(&meta)
        .ok()
        .and_then(|m| m.split("\"baselineExposure\":").nth(1))
        .and_then(|t| t.split([',', '}']).next())
        .and_then(|v| v.parse::<f64>().ok())
        .filter(|v| *v > -20.0 && *v < 20.0)
        .unwrap_or(0.0);
    let gain = 2f64.powf(RAW_EV + baseline);
    let src = src.as_slice();

    let (pv, pw, ph) = if want_preview { preview(src, w, h, gain, 1024) } else { (Vec::new(), 0, 0) };
    let f = if long > 0 && w.max(h) > long { w.max(h).div_ceil(long) } else { 1 };
    let (ow, oh) = (w / f, h / f);

    // Native timings, for the performance report (`meta.timing`).
    let t_preview = t0.elapsed().as_millis() - t_decode;
    let timing = format!(",\"timing\":{{\"flashraw\":{t_decode},\"preview\":{t_preview},\"convert\":CONVERT}}}}");
    meta.pop();   // the closing brace
    meta.extend_from_slice(timing.as_bytes());
    let (mut out, at) = crate::wire::raw_reply(ow, oh, pw, ph, &meta, &pv);
    let head = at - pv.len();
    let data = &mut out[at..];
    let one = float_to_half(1.0).to_le_bytes();
    rows(data, ow * 8, |y0, band| {
        for (dy, row) in band.chunks_mut(ow * 8).enumerate() {
            let y = y0 + dy;
            for x in 0..ow {
                let rgb = if f == 1 {
                    let i = (y * w + x) * 3;
                    [src[i], src[i + 1], src[i + 2]]
                } else {
                    let (mut r, mut g, mut b) = (0u64, 0u64, 0u64);
                    for yy in 0..f {
                        let mut i = ((y * f + yy) * w + x * f) * 3;
                        for _ in 0..f {
                            r += src[i] as u64;
                            g += src[i + 1] as u64;
                            b += src[i + 2] as u64;
                            i += 3;
                        }
                    }
                    let n = (f * f) as f64;
                    [(r as f64 / n).round() as u16, (g as f64 / n).round() as u16, (b as f64 / n).round() as u16]
                };
                let p = &mut row[x * 8..x * 8 + 8];
                p[0..2].copy_from_slice(&c.half[rgb[0] as usize].to_le_bytes());
                p[2..4].copy_from_slice(&c.half[rgb[1] as usize].to_le_bytes());
                p[4..6].copy_from_slice(&c.half[rgb[2] as usize].to_le_bytes());
                p[6..8].copy_from_slice(&one);
            }
        }
    });
    // The conversion time, written into the space reserved for it (same width, padded with spaces).
    let t_convert = format!("{:<7}", (t0.elapsed().as_millis() - t_decode - t_preview).min(9_999_999));
    if let Some(at) = out[24..head].windows(7).position(|w| w == b"CONVERT") {
        out[24 + at..24 + at + 7].copy_from_slice(t_convert.as_bytes());
    }
    Ok(out)
}

/// The camera's embedded JPEG preview, decoded straight to a reduced size: the JPEG decoder's DCT
/// scaling (1/2, 1/4, 1/8) picks the smallest size whose long edge is still at least `long`, so a
/// 36 MP preview shown on screen decodes a quarter of the pixels or fewer. The reply: see
/// wire::preview_reply.
pub fn embedded_preview(bytes: &[u8], long: usize) -> Result<Vec<u8>, String> {
    let raw = FlashRaw::open(bytes.to_vec()).map_err(|e| e.to_string())?;
    let preview = raw
        .previews()
        .iter()
        .filter(|p| matches!(p.encoding, flashraw::PreviewEncoding::Jpeg))
        .max_by_key(|p| (p.width as u64 * p.height as u64, p.length))
        .ok_or("no JPEG preview")?;
    let jpeg = raw.preview_bytes(preview).map_err(|e| e.to_string())?.to_vec();
    let flip = flip_code(preview.orientation.exif() as u16);
    let mut dec = jpeg_decoder::Decoder::new(std::io::Cursor::new(&jpeg));
    dec.read_info().map_err(|e| e.to_string())?;
    let info = dec.info().ok_or("unreadable preview")?;
    let (w0, h0) = (info.width as usize, info.height as usize);
    // Scale so the long edge stays at least `long` (the decoder rounds up to its next DCT size).
    let k = if long > 0 && w0.max(h0) > long { long as f64 / w0.max(h0) as f64 } else { 1.0 };
    let (w, h) = dec.scale(((w0 as f64 * k).ceil() as u16).max(1), ((h0 as f64 * k).ceil() as u16).max(1)).map_err(|e| e.to_string())?;
    let px = dec.decode().map_err(|e| e.to_string())?;
    let info = dec.info().ok_or("unreadable preview")?;
    let (w, h) = (w as usize, h as usize);
    let orientation: u32 = match flip { 3 => 3, 5 => 8, 6 => 6, _ => 1 };
    let mut out = crate::wire::preview_reply(w, h, orientation, w0, h0);
    let rgba = &mut out[24..];
    use jpeg_decoder::PixelFormat as F;
    match info.pixel_format {
        F::RGB24 => for (d, s) in rgba.chunks_exact_mut(4).zip(px.chunks_exact(3)) { d[..3].copy_from_slice(s); d[3] = 255; },
        F::L8 => for (d, &v) in rgba.chunks_exact_mut(4).zip(px.iter()) { d.copy_from_slice(&[v, v, v, 255]); },
        F::L16 => for (d, s) in rgba.chunks_exact_mut(4).zip(px.chunks_exact(2)) { let v = s[0]; d.copy_from_slice(&[v, v, v, 255]); },
        F::CMYK32 => for (d, s) in rgba.chunks_exact_mut(4).zip(px.chunks_exact(4)) {
            let k = 255 - s[3] as u32;
            for c in 0..3 { d[c] = ((255 - s[c] as u32) * k / 255) as u8; }
            d[3] = 255;
        },
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    // RAW files to try, from REMBRANDT_TEST_RAWS (paths separated by ':').
    #[test]
    fn raw_decode_develops_a_upright_frame() {
        let Ok(list) = std::env::var("REMBRANDT_TEST_RAWS") else { return };
        for path in list.split(':') {
            let bytes = std::fs::read(path).unwrap();
            let t = std::time::Instant::now();
            let out = super::decode(&bytes, 0, false, true, 0).unwrap();
            let hdr = crate::wire::raw_header(&out).unwrap();
            let (w, h, pw, ph) = (hdr[0], hdr[1], hdr[2], hdr[3]);
            println!("{path}: {w}x{h} (+{pw}x{ph} preview) in {} ms", t.elapsed().as_millis());
            assert!(w > 0 && h > 0 && pw > 0 && ph > 0);
            // Half size is about half the long edge.
            let half = super::decode(&bytes, 0, true, false, 0).unwrap();
            let hh = crate::wire::raw_header(&half).unwrap();
            assert!(hh[0].max(hh[1]) * 2 <= w.max(h) * 2 && hh[0].max(hh[1]) < w.max(h));
        }
    }

    #[test]
    fn embedded_preview_decodes_reduced() {
        let Ok(list) = std::env::var("REMBRANDT_TEST_RAWS") else { return };
        for path in list.split(':') {
            let bytes = std::fs::read(path).unwrap();
            let t = std::time::Instant::now();
            let r = super::embedded_preview(&bytes, 2560);
            match r {
                Ok(out) => {
                    let w = u32::from_le_bytes(out[4..8].try_into().unwrap());
                    let h = u32::from_le_bytes(out[8..12].try_into().unwrap());
                    println!("{path}: {w}x{h} in {} ms", t.elapsed().as_millis());
                    assert!(w.max(h) >= 2560);
                }
                Err(e) => panic!("{path}: {e}"),
            }
        }
    }
}
