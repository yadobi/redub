# Redub

What goes into the Chrome Web Store form. The package is `poc/dist/redub-<version>-store.zip` (`npm run package`).

| Field | Value |
|---|---|
| Category | Accessibility |
| Languages | English, Thai |
| Screenshots | `node store-shots.cjs` in `poc/` draws them, 1280x800, to `poc/dist/store/`: `-en` for English, `-th` for Thai |
| Store icon | `poc/extension/icons/128.png` |
| Privacy policy URL | A public address of [privacy.md](privacy.md) |
| Mature content | No |

## English

Add Thai subtitles and dubbing to YouTube videos with captions. Open a video, press **Dub in Thai**, and choose subtitles or a voice. Listen as soon as the first part is ready, and return to dubbed clips from your library. Works in desktop Chrome 138 or newer.

Free: Thai subtitles (Chrome translates them on your computer) and a basic Thai voice (one 60 MB download).

Paid, optional: better Gemini voices with your own OpenRouter key. An estimate of the voice and translation prices is shown before each job. You pay OpenRouter, not Redub. With a key, caption text, the clip title, the channel name and the Thai text to speak go to OpenRouter.

You can also connect an optional Redub service that you run yourself, for more voices and providers.

Redub code is GPL-3.0-or-later. The NECTEC TSync2 Thai voice is downloaded separately and is free for non-commercial use only under CC BY-NC-SA 3.0.

## ภาษาไทย

เพิ่มซับและเสียงพากย์ไทยให้คลิป YouTube ที่มีคำบรรยาย เปิดคลิป กด **พากย์ไทย** แล้วเลือกซับหรือเสียง เริ่มฟังได้เมื่อช่วงแรกพร้อม และกลับมาเปิดคลิปที่พากย์แล้วจากคลังได้ ใช้กับ Chrome รุ่น 138 ขึ้นไปบนคอมพิวเตอร์

ฟรี: ซับไทย (Chrome แปลในเครื่องของคุณ) และเสียงไทยพื้นฐาน (โหลดครั้งเดียว 60 MB)

เสียเงิน ถ้าต้องการ: เสียง Gemini ที่ดีกว่า ใช้ OpenRouter key ของคุณเอง เห็นค่าเสียงและค่าแปลโดยประมาณก่อนทุกงาน จ่ายให้ OpenRouter ไม่ใช่ Redub เมื่อใช้ key ข้อความซับ ชื่อคลิป ชื่อช่อง และข้อความไทยที่จะพูดจะถูกส่งไป OpenRouter

เชื่อมต่อ Redub service ที่คุณรันเองได้ หากต้องการเสียงและผู้ให้บริการเพิ่มเติม

โค้ด Redub ใช้ GPL-3.0-or-later โมเดลเสียงไทยจาก TSync2 ของ NECTEC ดาวน์โหลดแยก ใช้ฟรีเฉพาะงานที่ไม่ใช่เชิงพาณิชย์ตาม CC BY-NC-SA 3.0

## Permission justifications

| Permission | Purpose |
|---|---|
| `contextMenus` | Add the Redub action to the browser context menu. |
| `scripting` | Open the dubbing panel and read caption tracks from the YouTube player. |
| `storage` | Save settings, connection choices and recent clip metadata. |
| `offscreen` | Run the translator and the voice workers in a page of their own, so a dub goes on while the viewer watches. It plays no audio. |
| `unlimitedStorage` | Keep the downloaded voice and completed dubs in the browser's local storage. |
| `https://www.youtube.com/*` | Show the player control, open the panel and retrieve captions for the current clip. |
| `http://127.0.0.1/*` | Look for the optional service on the same computer, and connect to it. |
| Optional `https://openrouter.ai/*` | Asked only when the viewer saves their own OpenRouter key, not at install. It lets the extension send that key, the captions to translate and the Thai text to speak to OpenRouter, and read the key's remaining spending limit. It is one origin out of the optional access below. |
| Optional `https://*/*` and `http://*/*` | Request access to the specific service origin the viewer enters in settings. The address is configurable. |

## Privacy practices

**Single purpose:** Redub adds Thai subtitles and Thai dubbing to YouTube videos that have captions.

**Remote code:** No. Every script and WebAssembly file is inside the package. The Thai voice model from Hugging Face is data (ONNX weights and their configuration); no script is downloaded.

**Data usage.** These follow from [privacy.md](privacy.md); the owner confirms them in the form.

| Data type | Tick | Why |
|---|---|---|
| Authentication information | Yes | The viewer's own OpenRouter key, kept in the browser and sent only to OpenRouter. |
| Website content | Yes | Captions, the clip title and the channel name. They leave the browser only for a paid job, or for a service the viewer connects. |
| Web history | Yes | The clips dubbed or watched with Redub, kept in the browser for the recent list and the library. |
| Personally identifiable, health, financial, personal communications, location, user activity | No | Not collected. |

All three certifications apply: no data is sold, none is used for anything but the single purpose, and none for creditworthiness or lending.

## Note for the reviewer

No account is needed. Open a YouTube video with captions, press **Dub in Thai** in the player, then **Watch with Thai subtitles**. That is free and runs in the browser. The basic voice is a 60 MB download on the first use. Paid voices need the viewer's own OpenRouter key and can be skipped. The service at `127.0.0.1` is optional; without it the extension works on its own.
