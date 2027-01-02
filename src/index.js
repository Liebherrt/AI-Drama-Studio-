const ALLOWED_ORIGIN = "https://liebherrt.github.io";

const PRIMARY_MODEL = "gemini-3.8-flash";
const FALLBACK_MODEL = "gemini-3.5-flash-lite";
const MAX_SCRIPT_LENGTH = 40000;
const MAX_AUDIO_BASE64_LENGTH = 18 * 1024 * 1024;

function cors() {
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Idempotency-Key",
    "Content-Type": "application/json; charset=utf-8",
    "Vary": "Origin"
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: cors() });
}

function isTemporaryError(status) {
  return [408, 429, 500, 502, 503, 504].includes(status);
}

async function callGemini(model, parts, apiKey, timeoutMs = 55000, extraGenerationConfig = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts }],
          generationConfig: {
            maxOutputTokens: 6000,
            temperature: 0.1,
            ...extraGenerationConfig
          }
        }),
        signal: controller.signal
      }
    );

    const raw = await response.text();
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      data = { error: { message: raw.slice(0, 500) } };
    }

    return { ok: response.ok, status: response.status, data, model };
  } catch (error) {
    return {
      ok: false,
      status: error.name === "AbortError" ? 504 : 503,
      data: {
        error: {
          message: error.name === "AbortError"
            ? "Waktu tunggu model habis."
            : error.message
        }
      },
      model
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function callWithFallback(parts, apiKey, timeoutMs, generationConfig = {}) {
  const models = [PRIMARY_MODEL, FALLBACK_MODEL];
  let lastAttempt = null;

  for (const model of models) {
    const attempt = await callGemini(model, parts, apiKey, timeoutMs, generationConfig);
    if (attempt.ok) return attempt;

    lastAttempt = attempt;
    console.log("MODEL GAGAL:", model, attempt.status,
      attempt.data.error?.message || "");

    if (!isTemporaryError(attempt.status)) break;
  }

  return lastAttempt;
}

function extractText(result) {
  const candidate = result?.data?.candidates?.[0];
  const text = (candidate?.content?.parts || [])
    .map(part => part.text || "")
    .join("\n")
    .trim();

  return {
    text,
    finishReason: candidate?.finishReason || "UNKNOWN",
    blockReason: result?.data?.promptFeedback?.blockReason || null
  };
}

/*
 * Parser JSON tangguh:
 * - Mengambil satu objek JSON dari jawaban Gemini.
 * - Mengabaikan pagar Markdown.
 * - Mengubah karakter kontrol mentah di dalam string menjadi escape JSON.
 * - Tidak mengubah isi teks normal.
 */
function parseGeminiJson(text) {
  const cleaned = String(text || "")
    .replace(/^\uFEFF/, "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();

  const start = cleaned.indexOf("{");
  if (start < 0) throw new Error("Objek JSON tidak ditemukan.");

  let output = "";
  let inString = false;
  let escaped = false;
  let depth = 0;
  let foundEnd = false;

  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    const code = cleaned.charCodeAt(i);

    if (inString) {
      if (escaped) {
        output += ch;
        escaped = false;
        continue;
      }

      if (ch === "\\") {
        output += ch;
        escaped = true;
        continue;
      }

      if (ch === '"') {
        output += ch;
        inString = false;
        continue;
      }

      if (code < 32) {
        if (ch === "\n") output += "\\n";
        else if (ch === "\r") output += "\\r";
        else if (ch === "\t") output += "\\t";
        else output += "\\u" + code.toString(16).padStart(4, "0");
        continue;
      }

      output += ch;
      continue;
    }

    if (ch === '"') {
      inString = true;
      output += ch;
      continue;
    }

    if (ch === "{") depth++;
    if (ch === "}") depth--;

    output += ch;

    if (depth === 0) {
      foundEnd = true;
      break;
    }
  }

  if (!foundEnd || inString || escaped) {
    throw new Error("Struktur JSON dari Gemini tidak lengkap.");
  }

  return JSON.parse(output);
}

const CHARACTER_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    characters: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          name: { type: "STRING" },
          role: { type: "STRING" },
          appearance: { type: "STRING" },
          personality: { type: "STRING" },
          evidence: { type: "STRING" }
        },
        required: ["name", "role", "appearance", "personality", "evidence"]
      }
    }
  },
  required: ["characters"]
};

async function generateValidCharacterJson(prompt, apiKey) {
  // Hindari responseSchema yang dapat ditolak/diabaikan oleh sebagian model.
  // JSON mode saja lebih kompatibel; hasil tetap divalidasi ketat oleh parser.
  const jsonConfig = { responseMimeType: "application/json" };
  let lastDiagnostic = "";

  const attempts = [
    { label: "JSON mode", prompt },
    {
      label: "JSON mode retry",
      prompt: prompt + `\n\nPENGINGAT FORMAT: Keluarkan tepat satu objek JSON valid.\nGunakan bentuk {"characters":[{"name":"...","role":"...","appearance":"...","personality":"...","evidence":"..."}]}.\nJangan keluarkan teks lain, markdown, atau pagar kode. Setiap nilai harus string satu paragraf.`
    }
  ];

  for (let index = 0; index < attempts.length; index++) {
    const attempt = await callWithFallback(
      [{ text: attempts[index].prompt }],
      apiKey,
      55000,
      jsonConfig
    );

    if (!attempt?.ok) {
      const apiMessage = attempt?.data?.error?.message || "Gemini tidak mengembalikan respons sukses.";
      lastDiagnostic = `Permintaan ${attempts[index].label} gagal (HTTP ${attempt?.status || "tidak diketahui"}): ${apiMessage}`;
      // Kesalahan autentikasi/konfigurasi tidak akan sembuh dengan prompt kedua.
      if ([400, 401, 403].includes(attempt?.status)) break;
      continue;
    }

    const extracted = extractText(attempt);
    if (!extracted.text) {
      lastDiagnostic = `Respons Gemini kosong. finishReason=${extracted.finishReason}; blockReason=${extracted.blockReason || "tidak ada"}.`;
      continue;
    }

    try {
      const parsed = parseGeminiJson(extracted.text);
      if (!Array.isArray(parsed.characters) || !parsed.characters.length) {
        throw new Error("Daftar characters kosong atau tidak ditemukan.");
      }
      const valid = parsed.characters.every(c =>
        c && typeof c === "object" &&
        String(c.name || "").trim() &&
        String(c.role || "").trim() &&
        String(c.appearance || "").trim() &&
        String(c.personality || "").trim() &&
        String(c.evidence || "").trim()
      );
      if (!valid) throw new Error("Satu atau lebih objek karakter tidak memiliki lima properti wajib.");
      return {
        ok: true,
        parsed,
        model: attempt.model,
        repaired: index > 0,
        finishReason: extracted.finishReason
      };
    } catch (parseError) {
      lastDiagnostic = `JSON Gemini tidak lolos validasi: ${parseError.message}. finishReason=${extracted.finishReason}. Cuplikan respons: ${extracted.text.slice(0, 500)}`;
    }
  }

  return {
    ok: false,
    error: "Gemini belum menghasilkan profil kelompok yang valid.",
    details: lastDiagnostic || "Gemini tidak mengembalikan JSON yang dapat dibaca.",
    model: null
  };
}

async function transcribeAudio(body, apiKey) {
  const audioBase64 = String(body.audioBase64 || "")
    .replace(/^data:audio\/[^;]+;base64,/, "");
  const mimeType = String(body.mimeType || "audio/mp4").toLowerCase();
  const fileName = String(body.fileName || "audio-tanpa-nama").slice(0, 240);
  const characterFolder = String(body.characterFolder || "Belum diketahui").slice(0, 160);

  if (!audioBase64) return json({ error: "Data audio kosong." }, 400);

  if (audioBase64.length > MAX_AUDIO_BASE64_LENGTH) {
    return json({
      error: "Audio terlalu besar untuk jalur pemrosesan ini.",
      details: "Batas sementara sekitar 13 MB data audio per permintaan. Pecah atau kompres audio terlebih dahulu."
    }, 413);
  }

  if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(mimeType)) {
    return json({ error: "Format MIME audio tidak valid." }, 400);
  }

  const prompt = `
Tugas: transkripsikan rekaman dialog drama secara teliti.

Informasi berkas:
Nama file: ${fileName}
Folder/peran Google Drive: ${characterFolder}

Aturan:
- Dengarkan audio yang dilampirkan, jangan menebak berdasarkan nama file.
- Tuliskan ucapan yang benar-benar terdengar dalam bahasa aslinya.
- Jangan memperbaiki tata bahasa, mengubah kata, atau menambah dialog.
- Jika ada beberapa pembicara, pisahkan berdasarkan pembicara jika suaranya dapat dibedakan.
- Tandai bagian yang tidak jelas dengan [tidak jelas], jangan mengarang.
- Sertakan perkiraan apakah audio berisi dialog, narasi, musik, hening, atau suara lain.
- Beri tingkat keyakinan transkripsi: tinggi, sedang, atau rendah.
- Jangan menyatakan nama tokoh berdasarkan suara saja. Folder hanya petunjuk peran, bukan bukti identitas pembicara.

Keluarkan hasil dengan format:
NAMA FILE:
FOLDER/PERAN:
JENIS AUDIO:
TRANSKRIP VERBATIM:
PEMBICARA TERDENGAR:
BAGIAN TIDAK JELAS:
TINGKAT KEYAKINAN:
`;

  const result = await callWithFallback([
    { text: prompt },
    { inline_data: { mime_type: mimeType, data: audioBase64 } }
  ], apiKey, 55000);

  if (!result?.ok) {
    return json({
      error: "Gemini gagal menganalisis audio.",
      details: result?.data?.error?.message || "Layanan Gemini tidak merespons.",
      providerStatus: result?.status || 503,
      model: result?.model || null
    }, 502);
  }

  const extracted = extractText(result);
  if (!extracted.text) {
    return json({
      error: "Gemini tidak menghasilkan transkripsi.",
      details: extracted.finishReason,
      model: result.model
    }, 502);
  }

  return json({
    status: "success",
    action: "transcribe-audio",
    fileName,
    characterFolder,
    model: result.model,
    finishReason: extracted.finishReason,
    transcript: extracted.text
  });
}

async function matchTranscripts(body, apiKey) {
  const script = String(body.script || "").trim();
  const transcripts = Array.isArray(body.transcripts) ? body.transcripts : [];

  if (!script) return json({ error: "Naskah masih kosong." }, 400);
  if (script.length > MAX_SCRIPT_LENGTH) {
    return json({ error: "Naskah terlalu panjang. Maksimal 40.000 karakter." }, 413);
  }
  if (!transcripts.length) {
    return json({ error: "Belum ada hasil transkripsi audio." }, 400);
  }
  if (transcripts.length > 30) {
    return json({
      error: "Maksimal 30 hasil transkripsi per batch pencocokan.",
      details: "Kirim beberapa batch kecil agar hasil tetap teliti."
    }, 413);
  }

  const prompt = `
Kamu adalah editor dialog dan penyelia kontinuitas film.

Cocokkan transkrip audio berikut dengan dialog dalam naskah asli.
JANGAN menulis ulang, memperbaiki, meringkas, atau mengubah dialog naskah.
Jangan memaksakan kecocokan jika bukti tidak cukup.

NASKAH ASLI:
${script}

HASIL TRANSKRIP AUDIO:
${JSON.stringify(transcripts)}

Keluarkan laporan berbahasa Indonesia dengan:
1. TABEL PEMETAAN AUDIO: nama file, folder/peran, kutipan dialog naskah yang cocok (salin persis), nomor/posisi adegan jika dapat ditentukan, tingkat kecocokan (tinggi/sedang/rendah), alasan.
2. AUDIO BELUM COCOK: file yang tidak ditemukan pasangannya.
3. DIALOG BELUM MEMILIKI AUDIO: dialog naskah yang belum ditemukan rekamannya.
4. KEMUNGKINAN DUPLIKAT: rekaman yang tampaknya berisi dialog sama.
5. PERLU PEMERIKSAAN MANUAL: transkrip tidak jelas atau nama tokoh tidak pasti.
6. URUTAN YANG DISARANKAN: urutan rekaman menurut urutan kemunculan dialog di naskah.

Penting:
- Folder karakter hanya petunjuk awal, jangan jadikan bukti tunggal.
- Jika transkrip tidak sama persis, tampilkan kutipan yang terdengar dan kutipan naskah secara terpisah.
- Jangan membuat timestamp audio jika tidak disediakan.
- Jangan mengubah urutan cerita.
`;

  const result = await callWithFallback([{ text: prompt }], apiKey, 55000);
  if (!result?.ok) {
    return json({
      error: "Gemini gagal mencocokkan transkrip.",
      details: result?.data?.error?.message || "Layanan Gemini tidak merespons.",
      providerStatus: result?.status || 503,
      model: result?.model || null
    }, 502);
  }

  const extracted = extractText(result);
  if (!extracted.text) {
    return json({
      error: "Gemini tidak menghasilkan laporan pencocokan.",
      details: extracted.finishReason,
      model: result.model
    }, 502);
  }

  return json({
    status: "success",
    action: "match-transcripts",
    model: result.model,
    finishReason: extracted.finishReason,
    matchingReport: extracted.text
  });
}

async function extractCharacters(body, apiKey) {
  const script = String(body.script || "").trim();
  const transcripts = Array.isArray(body.transcripts) ? body.transcripts : [];
  const characterFolder = String(body.characterFolder || "").trim().slice(0, 180);

  if (!script) return json({ error: "Naskah masih kosong." }, 400);
  if (script.length > MAX_SCRIPT_LENGTH) {
    return json({ error: "Naskah terlalu panjang. Maksimal 40.000 karakter." }, 413);
  }
  if (!characterFolder) {
    return json({
      error: "Nama kelompok karakter tidak dikirim oleh halaman aplikasi.",
      details: "Refresh halaman setelah memasang frontend V14, lalu coba lagi."
    }, 400);
  }
  if (!transcripts.length) {
    return json({ error: "Batch transkrip kosong.", details: "Frontend harus mengirim minimal satu transkrip valid untuk kelompok ini." }, 400);
  }
  if (transcripts.length > 30) {
    return json({ error: "Batch melebihi batas 30 transkrip.", details: "Frontend harus membagi kelompok menjadi batch berisi maksimal 30 transkrip." }, 413);
  }

  // Batasi ukuran tiap transkrip agar prompt kelompok tidak membengkak.
  const compactTranscripts = transcripts.map((item, index) => ({
    index: index + 1,
    fileName: String(item?.fileName || "").slice(0, 240),
    characterFolder: String(item?.characterFolder || characterFolder).slice(0, 180),
    transcript: String(item?.transcript || "").slice(0, 1800)
  }));

  const prompt = `
Kamu adalah penyelia karakter untuk produksi film animasi 3D.

TUGAS KHUSUS KELOMPOK INI:
Buat profil HANYA untuk tokoh yang menjadi sasaran folder dubbing berikut:
NAMA FOLDER / KELOMPOK: ${characterFolder}

Ini adalah satu kelompok dari beberapa folder pemeran. JANGAN membuat profil untuk semua tokoh di naskah.
JANGAN memasukkan tokoh lain yang hanya disebut, berbicara, atau muncul di naskah tetapi bukan pemilik kelompok folder ini.
Gunakan nama folder sebagai petunjuk utama kelompok yang sedang dikerjakan, lalu cocokkan dengan nama/peran tokoh dalam naskah dan isi transkrip. Bila folder memuat nama panggilan dan nama dalam tanda kurung, anggap keduanya sebagai petunjuk nama yang sama.
Jika kelompok folder merujuk pada satu tokoh, kembalikan tepat satu profil untuk tokoh tersebut. Jika bukti jelas menunjukkan folder ini memuat lebih dari satu tokoh, kembalikan hanya tokoh-tokoh yang memang termasuk kelompok ini.
Jangan mengembalikan daftar seluruh pemeran.

SUMBER:
1. Naskah adalah sumber utama untuk nama, peran, tindakan, dan kepribadian.
2. Transkrip di bawah berasal dari folder kelompok yang sedang diproses; gunakan sebagai bukti tambahan.
3. Jangan menganggap isi dialog atau nama file sebagai bukti mutlak bila bertentangan dengan naskah.

ATURAN PROFIL:
- Jangan menciptakan tokoh baru.
- Pertahankan ejaan nama tokoh yang dipakai naskah.
- Jika detail fisik tidak disebutkan, isi appearance dengan "Belum ditentukan dalam naskah; usulan visual AI dapat ditambahkan saat pengarahan desain".
- Jika kepribadian kurang bukti, jelaskan singkat berdasarkan bukti terbatas; jangan mengarang.
- Isi semua lima properti pada setiap objek: name, role, appearance, personality, evidence.
- Setiap properti harus berupa string singkat, satu paragraf, tanpa daftar panjang atau baris baru.
- Keluarkan JSON saja sesuai skema. Jangan sertakan markdown, komentar, atau teks di luar JSON.

NASKAH ASLI:
${script}

TRANSKRIP KHUSUS FOLDER ${characterFolder}:
${JSON.stringify(compactTranscripts)}
`;

  const generated = await generateValidCharacterJson(prompt, apiKey);
  if (!generated.ok) {
    return json({
      error: generated.error || "Gemini gagal menyusun profil kelompok.",
      details: generated.details || generated.error || "Gemini tidak mengembalikan detail kesalahan.",
      raw: generated.raw || undefined,
      model: generated.model || null,
      characterFolder,
      safeToRetry: true
    }, 502);
  }

  const characters = Array.isArray(generated.parsed.characters)
    ? generated.parsed.characters : [];
  const cleanCharacters = characters.map(c => ({
    name: String(c?.name || "").trim(),
    role: String(c?.role || "").trim() || ("Tokoh dalam kelompok " + characterFolder),
    appearance: String(c?.appearance || "").trim() || "Belum ditentukan dalam naskah; perlu arahan desain visual.",
    personality: String(c?.personality || "").trim() || "Informasi kepribadian terbatas; gunakan tindakan dan dialog dalam naskah sebagai acuan.",
    evidence: String(c?.evidence || "").trim() || "Diidentifikasi dari naskah dan transkrip kelompok " + characterFolder + "."
  })).filter(c => c.name);

  if (!cleanCharacters.length) {
    return json({
      error: "Gemini tidak menemukan nama tokoh untuk kelompok ini.",
      details: "Pastikan nama folder sesuai dengan nama/peran tokoh pada naskah. Tidak ada hasil yang disimpan.",
      characterFolder,
      model: generated.model,
      safeToRetry: true
    }, 502);
  }

  // Defense-in-depth: jangan izinkan model mengembalikan cast lengkap.
  // Prompt sudah membatasi kelompok; di sini batasi duplikasi nama dan jumlah hasil.
  const seen = new Set();
  const uniqueCharacters = cleanCharacters.filter(c => {
    const key = c.name.toLocaleLowerCase("id-ID");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 5);

  return json({
    status: "success",
    action: "extract-characters",
    characterFolder,
    model: generated.model,
    jsonAutoRepaired: generated.repaired,
    finishReason: generated.finishReason || "UNKNOWN",
    characters: uniqueCharacters
  });
}

async function orderTranscripts(body, apiKey) {
  const script = String(body.script || "").trim();
  const transcripts = Array.isArray(body.transcripts) ? body.transcripts : [];

  if (!script) return json({ error: "Naskah masih kosong." }, 400);
  if (!transcripts.length || transcripts.length > 30) {
    return json({ error: "Kirim 1–30 transkrip per batch." }, 400);
  }

  const prompt = `Kamu adalah continuity editor film. Cocokkan SETIAP rekaman berikut dengan naskah. Kembalikan JSON VALID SAJA, tanpa markdown.
NASKAH:
${script}
DATA AUDIO:
${JSON.stringify(transcripts)}
Bentuk wajib:
{"items":[{"fileName":"nama file persis","characterFolder":"folder persis","sceneNumber":1,"dialogueOrder":1,"matchedQuote":"kutipan dialog naskah persis","confidence":"high|medium|low","status":"matched|unmatched"}]}
Aturan:
- Hanya masukkan rekaman yang diberikan, satu item per rekaman, jangan hilangkan file.
- Jangan mengarang kecocokan. Jika ragu, status unmatched dan confidence low.
- sceneNumber dan dialogueOrder adalah urutan kemunculan di naskah, bukan urutan file/folder.
- Kutipan harus salinan persis dari naskah. Jika tidak ditemukan, matchedQuote kosong.
- Folder hanya petunjuk identitas, bukan bukti tunggal.
- Untuk dialog yang cocok, urutkan berdasarkan kemunculan dalam naskah.
- Jangan menulis karakter kontrol mentah di dalam string JSON.
`;

  const result = await callWithFallback([{ text: prompt }], apiKey, 55000);
  if (!result?.ok) {
    return json({
      error: "Gemini gagal menyusun urutan produksi.",
      details: result?.data?.error?.message || "Layanan Gemini tidak merespons."
    }, 502);
  }

  const extracted = extractText(result);
  try {
    const parsed = parseGeminiJson(extracted.text);
    if (!Array.isArray(parsed.items)) {
      throw new Error("Daftar items tidak ditemukan.");
    }

    const items = parsed.items.map(x => ({
      fileName: String(x?.fileName || ""),
      characterFolder: String(x?.characterFolder || ""),
      sceneNumber: Number(x?.sceneNumber) || 999,
      dialogueOrder: Number(x?.dialogueOrder) || 999999,
      matchedQuote: String(x?.matchedQuote || ""),
      confidence: String(x?.confidence || "low"),
      status: x?.status === "matched" && String(x?.matchedQuote || "").trim()
        ? "matched"
        : "unmatched"
    }));

    return json({
      status: "success",
      action: "order-transcripts",
      model: result.model,
      items
    });
  } catch (error) {
    return json({
      error: "Hasil urutan produksi bukan JSON valid.",
      details: error.message,
      raw: extracted.text.slice(0, 1500)
    }, 502);
  }
}

async function analyzeScript(body, apiKey) {
  const script = String(body.script || "").trim();

  if (!script) return json({ error: "Naskah masih kosong." }, 400);
  if (script.length > MAX_SCRIPT_LENGTH) {
    return json({ error: "Naskah terlalu panjang. Maksimal 40.000 karakter." }, 413);
  }

  const characters = Array.isArray(body.characters) ? body.characters : [];
  const settings = body.settings || {};

  const prompt = `
Kamu adalah AI DRAMA STUDIO, ahli perencanaan film animasi 3D.

Buat rancangan produksi animasi berdasarkan naskah pengguna.

PENGATURAN PRODUKSI:
Gaya visual: ${settings.style || "3D Animated Family Film"}
Format: ${settings.format || "16:9 Landscape"}
Durasi: ${settings.duration || "Mengikuti durasi dubbing"}
Musik: ${settings.music || "Rekomendasi AI otomatis"}

PROFIL KARAKTER:
${JSON.stringify(characters)}

ATURAN:
- Pertahankan wajah, rambut, pakaian, usia visual, dan ciri khas setiap karakter.
- Pertahankan urutan dan inti cerita.
- Jangan menghilangkan dialog penting.
- Jangan mengarang dialog baru.
- Jaga konsistensi lokasi dan properti.
- Jangan mengklaim telah menganalisis audio pada permintaan ini.
- Gunakan bahasa Indonesia.
- Jika informasi tidak tersedia, tulis "Belum ditentukan".

HASIL WAJIB MEMILIKI ENAM BAGIAN:

BAGIAN 1 — IDENTITAS CERITA
Judul, genre, tema, ringkasan, pesan moral, dan suasana cerita.

BAGIAN 2 — DATABASE KARAKTER
Nama, peran, kepribadian, wajah, rambut, usia visual, pakaian, ciri khas, dan konsistensi visual.

BAGIAN 3 — RANCANGAN ADEGAN
Nomor adegan, judul, lokasi, waktu, karakter, suasana, kejadian, dialog asli, aksi, ekspresi, properti, dan transisi.

BAGIAN 4 — STORYBOARD PER SHOT
Nomor shot, deskripsi visual, jenis kamera, sudut kamera, gerakan kamera, gerakan karakter, ekspresi, pencahayaan, durasi perkiraan, dialog/audio, dan prompt visual AI dalam Bahasa Inggris.

BAGIAN 5 — ARAHAN AUDIO
Musik latar, efek suara, suasana audio, titik masuk musik, dan arahan sinkronisasi dialog.

BAGIAN 6 — RENCANA PRODUKSI
Jumlah adegan, jumlah shot, perkiraan durasi, daftar karakter, lokasi, kebutuhan visual, tantangan konsistensi, dan urutan produksi.

Buat hasil yang terstruktur, informatif, dan tidak berulang.
Utamakan kelengkapan alur cerita.

NASKAH DRAMA:
${script}
`;

  const result = await callWithFallback([{ text: prompt }], apiKey, 55000);
  if (!result?.ok) {
    return json({
      error: "Gemini gagal memproses naskah.",
      details: result?.data?.error?.message || "Kesalahan layanan Gemini.",
      providerStatus: result?.status || 503,
      model: result?.model || null
    }, 502);
  }

  const extracted = extractText(result);
  if (!extracted.text) {
    return json({
      error: "Gemini tidak menghasilkan analisis.",
      details: extracted.finishReason || extracted.blockReason || "Hasil kosong.",
      model: result.model
    }, 502);
  }

  return json({
    status: "success",
    action: "analyze-script",
    model: result.model,
    version: "AI Drama Studio Worker V15 - Compatible JSON Mode + Detailed Gemini Diagnostics + Automatic Transcript Batching + Group-Scoped Character Profiles + MagicHour",
    finishReason: extracted.finishReason,
    analysis: extracted.text
  });
}


async function geminiCharacterSheet(body, apiKey) {
  const imageBase64 = String(body.imageBase64 || "").replace(/^data:image\/[^;]+;base64,/, "");
  const mimeType = String(body.mimeType || "image/jpeg").toLowerCase();
  const characterName = String(body.characterName || "Karakter").slice(0, 100);
  const prompt = String(body.prompt || "").slice(0, 5000);
  if (!imageBase64 || imageBase64.length > 16 * 1024 * 1024) {
    return json({ error: "Foto kosong atau terlalu besar. Batas data foto sekitar 12 MB." }, 400);
  }
  if (!/^image\/(jpeg|png|webp)$/i.test(mimeType)) {
    return json({ error: "Format foto harus JPG, PNG, atau WebP." }, 400);
  }
  const instruction = `Buat satu gambar lembar referensi karakter untuk pemodelan 3D Blender. Nama karakter: ${characterName}. ${prompt}
Pertahankan identitas visual orang dalam foto sebagai referensi desain. Empat tampilan harus menggambarkan satu karakter yang sama dengan wajah, rambut, pakaian, dan proporsi konsisten. Tampilkan seluruh tubuh, jangan potong kepala atau kaki. Gambar harus bersih, tajam, latar studio polos, tanpa teks, tanpa watermark. Ini adalah character turnaround sheet untuk pemodel 3D, bukan kolase adegan.`;
  const result = await callGemini(
    "gemini-2.5-flash-image",
    [{ text: instruction }, { inline_data: { mime_type: mimeType, data: imageBase64 } }],
    apiKey,
    110000,
    { responseModalities: ["TEXT", "IMAGE"] }
  );
  if (!result.ok) {
    return json({
      error: "Gemini gagal membuat lembar referensi karakter.",
      details: result.data?.error?.message || "Model gambar tidak merespons.",
      providerStatus: result.status,
      model: result.model
    }, 502);
  }
  const parts = result.data?.candidates?.[0]?.content?.parts || [];
  const image = parts.find(part => part.inlineData?.data || part.inline_data?.data);
  const imageData = image?.inlineData || image?.inline_data;
  if (!imageData?.data) {
    const diagnostic = parts.map(part => part.text || "").join("\n").slice(0, 1200);
    return json({
      error: "Gemini tidak mengembalikan gambar.",
      details: diagnostic || "Respons model tidak berisi image output.",
      model: result.model
    }, 502);
  }
  return json({
    status: "success",
    action: "gemini-character-sheet",
    characterName,
    model: result.model,
    image: { mimeType: imageData.mimeType || imageData.mime_type || "image/png", data: imageData.data }
  });
}


const MAGIC_HOUR_BASE = "https://api.magichour.ai";

async function magicRequest(path, env, options = {}) {
  if (!env.MAGIC_HOUR_API_KEY) {
    return {
      ok: false,
      status: 500,
      data: { error: { message: "MAGIC_HOUR_API_KEY belum dipasang di Cloudflare Worker." } }
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);

  try {
    const response = await fetch(MAGIC_HOUR_BASE + path, {
      ...options,
      signal: controller.signal,
      headers: {
        "Authorization": "Bearer " + env.MAGIC_HOUR_API_KEY,
        ...(options.headers || {})
      }
    });

    const raw = await response.text();
    let data;
    try {
      data = raw ? JSON.parse(raw) : {};
    } catch {
      data = { error: { message: raw.slice(0, 1000) } };
    }

    return { ok: response.ok, status: response.status, data };
  } catch (error) {
    const timedOut = error && error.name === "AbortError";
    console.error("MAGICHOUR REQUEST ERROR:", path,
      timedOut ? "TIMEOUT" : error.message);

    return {
      ok: false,
      status: timedOut ? 504 : 502,
      data: {
        error: {
          message: timedOut
            ? "MagicHour tidak merespons dalam 12 detik. Coba lagi beberapa saat."
            : "Worker gagal terhubung ke MagicHour: " + error.message
        }
      }
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function magicAccount(env) {
  const result = await magicRequest("/v1/account", env);
  if (!result.ok) {
    return json({
      error: "Gagal membaca akun MagicHour.",
      details: result.data.message || result.data.error?.message || "Permintaan ditolak.",
      providerStatus: result.status
    }, 502);
  }
  return json({ status: "success", action: "magic-account", account: result.data });
}

async function magicEstimateImageVideo(body, env) {
  const seconds = Math.max(1, Math.min(10, Number(body.seconds || 5)));
  const model = "ltx-2.5";
  const resolution = "480p";
  const params = new URLSearchParams({
    tool: "image-to-video",
    model,
    resolution,
    end_seconds: String(seconds),
    audio: "false"
  });

  const result = await magicRequest("/v1/estimate/video?" + params.toString(), env);
  if (!result.ok) {
    return json({
      error: "Gagal menghitung estimasi kredit MagicHour.",
      details: result.data.message || result.data.error?.message || "Permintaan estimasi ditolak.",
      providerStatus: result.status
    }, 502);
  }

  return json({
    status: "success",
    action: "magic-estimate-image-video",
    seconds,
    model,
    resolution,
    estimate: result.data
  });
}

async function magicUploadUrls(body, env) {
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length || items.length > 10) {
    return json({ error: "Daftar upload harus berisi 1–10 file." }, 400);
  }

  for (const item of items) {
    if (!["image", "audio", "video"].includes(item.type) ||
        !/^[a-z0-9]{2,5}$/i.test(item.extension || "")) {
      return json({ error: "Jenis file atau ekstensi tidak valid." }, 400);
    }
  }

  const result = await magicRequest("/v1/files/upload-urls", env, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items })
  });

  if (!result.ok) {
    return json({
      error: "Gagal meminta URL upload MagicHour.",
      details: result.data.message || result.data.error?.message || "Upload URL ditolak.",
      providerStatus: result.status
    }, 502);
  }

  return json({ status: "success", action: "magic-upload-urls", result: result.data });
}

async function magicUploadImageProxy(body, env) {
  const base64 = String(body.file_base64 || "");
  const mimeType = String(body.mime_type || "image/jpeg").toLowerCase();
  const extension = String(body.extension || "jpg").toLowerCase();

  if (!base64 || base64.length > 16 * 1024 * 1024) {
    return json({ error: "Foto kosong atau terlalu besar. Maksimal sekitar 12 MB." }, 400);
  }
  if (!mimeType.startsWith("image/") ||
      !/^(png|jpg|jpeg|webp|heic|heif|avif|bmp|tif|tiff)$/i.test(extension)) {
    return json({ error: "Format foto tidak didukung." }, 400);
  }

  const upload = await magicRequest("/v1/files/upload-urls", env, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items: [{ type: "image", extension }] })
  });

  if (!upload.ok) {
    return json({
      error: "Gagal meminta URL upload foto.",
      details: upload.data.message || upload.data.error?.message || "Upload URL ditolak."
    }, 502);
  }

  const item = upload.data.items?.[0];
  if (!item?.upload_url || !item?.file_path) {
    return json({ error: "MagicHour tidak mengembalikan data upload yang lengkap." }, 502);
  }

  let bytes;
  try {
    const binary = atob(base64);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
  } catch {
    return json({ error: "Data foto base64 tidak valid." }, 400);
  }

  const put = await fetch(item.upload_url, {
    method: "PUT",
    headers: { "Content-Type": mimeType },
    body: bytes
  });

  if (!put.ok) {
    return json({
      error: "Upload foto ke penyimpanan MagicHour gagal.",
      details: "HTTP " + put.status
    }, 502);
  }

  return json({
    status: "success",
    action: "magic-upload-image",
    file_path: item.file_path
  });
}

async function magicCreateImageVideo(body, env) {
  if (body.approved !== true) {
    return json({
      error: "Render belum disetujui. Estimasi harus ditinjau dan render disetujui secara eksplisit."
    }, 400);
  }

  const imagePath = String(body.image_file_path || "").trim();
  const prompt = String(body.prompt || "").trim();
  const seconds = Number(body.seconds || 5);

  if (!imagePath.startsWith("api-assets/") || !prompt ||
      !Number.isInteger(seconds) || seconds < 1 || seconds > 10) {
    return json({
      error: "Data render tidak valid. Gunakan file_path MagicHour, prompt, dan durasi 1–10 detik."
    }, 400);
  }

  const payload = {
    name: String(body.name || "AI Drama Studio - Key Scene").slice(0, 100),
    assets: { image_file_path: imagePath },
    model: "ltx-2.5",
    resolution: "480p",
    end_seconds: seconds,
    audio: false,
    style: { prompt }
  };

  const headers = { "Content-Type": "application/json" };
  if (body.idempotency_key) {
    headers["Idempotency-Key"] = String(body.idempotency_key).slice(0, 120);
  }

  const result = await magicRequest("/v1/image-to-video", env, {
    method: "POST",
    headers,
    body: JSON.stringify(payload)
  });

  if (!result.ok) {
    return json({
      error: "MagicHour gagal memulai render.",
      details: result.data.message || result.data.error?.message || "Permintaan render ditolak.",
      providerStatus: result.status
    }, 502);
  }

  return json({
    status: "success",
    action: "magic-create-image-video",
    project: result.data
  });
}

async function magicProjectStatus(body, env) {
  const id = String(body.project_id || "").trim();
  if (!/^[A-Za-z0-9_-]{5,100}$/.test(id)) {
    return json({ error: "ID proyek MagicHour tidak valid." }, 400);
  }

  const result = await magicRequest(
    "/v1/video-projects/" + encodeURIComponent(id),
    env
  );

  if (!result.ok) {
    return json({
      error: "Gagal membaca status proyek MagicHour.",
      details: result.data.message || result.data.error?.message || "Proyek tidak ditemukan.",
      providerStatus: result.status
    }, 502);
  }

  return json({
    status: "success",
    action: "magic-project-status",
    project: result.data
  });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors() });
    }

    if (origin && origin !== ALLOWED_ORIGIN) {
      return json({ error: "Origin tidak diizinkan." }, 403);
    }

    if (request.method === "GET") {
      return json({
        status: "online",
        service: "AI Drama Studio",
        version: "Worker V15 - Compatible JSON Mode + Detailed Gemini Diagnostics + Automatic Transcript Batching + Group-Scoped Character Profiles + Final Film Pipeline + MagicHour",
        primaryModel: PRIMARY_MODEL,
        fallbackModel: FALLBACK_MODEL,
        capabilities: [
          "analyze-script",
          "transcribe-audio",
          "match-transcripts",
          "order-transcripts",
          "extract-characters",
          "magic-account",
          "gemini-character-sheet",
          "magic-estimate-image-video",
          "magic-upload-urls",
          "magic-upload-image",
          "magic-create-image-video",
          "magic-project-status"
        ],
        note: "Audio harus dikirim dari website satu per satu atau dalam batch kecil. Worker tidak mengambil file Drive sendiri."
      });
    }

    if (request.method !== "POST") {
      return json({ error: "Method not allowed." }, 405);
    }

    try {
      const body = await request.json();
      const action = String(body.action || "analyze-script");

      if (action === "gemini-character-sheet") return await geminiCharacterSheet(body, env.GEMINI_API_KEY || "");
      if (action === "magic-account") return await magicAccount(env);
      if (action === "magic-estimate-image-video") return await magicEstimateImageVideo(body, env);
      if (action === "magic-upload-urls") return await magicUploadUrls(body, env);
      if (action === "magic-upload-image") return await magicUploadImageProxy(body, env);
      if (action === "magic-create-image-video") return await magicCreateImageVideo(body, env);
      if (action === "magic-project-status") return await magicProjectStatus(body, env);

      if (!env.GEMINI_API_KEY) {
        return json({ error: "GEMINI_API_KEY belum dipasang di Cloudflare." }, 500);
      }

      if (action === "transcribe-audio") {
        return await transcribeAudio(body, env.GEMINI_API_KEY);
      }
      if (action === "match-transcripts") {
        return await matchTranscripts(body, env.GEMINI_API_KEY);
      }
      if (action === "order-transcripts") {
        return await orderTranscripts(body, env.GEMINI_API_KEY);
      }
      if (action === "extract-characters") {
        return await extractCharacters(body, env.GEMINI_API_KEY);
      }
      if (action === "analyze-script") {
        return await analyzeScript(body, env.GEMINI_API_KEY);
      }

      return json({
        error: "Action tidak dikenal.",
        supportedActions: [
          "analyze-script",
          "transcribe-audio",
          "match-transcripts",
          "order-transcripts",
          "extract-characters",
          "magic-account",
          "gemini-character-sheet",
          "magic-estimate-image-video",
          "magic-upload-urls",
          "magic-upload-image",
          "magic-create-image-video",
          "magic-project-status"
        ]
      }, 400);

    } catch (error) {
      console.error("WORKER ERROR:", error);
      return json({
        error: "Terjadi kesalahan pada server.",
        details: error.message
      }, 500);
    }
  }
};
