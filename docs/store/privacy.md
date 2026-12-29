# Redub privacy policy

## On-device mode

Redub reads captions and clip details from the YouTube player when you use it. YouTube receives ordinary player and caption requests, including the clip and caption track requested. Redub does not upload its translations or dubbed audio to YouTube.

The toolbar menu and the library show a thumbnail for each clip listed there. The browser loads these pictures from YouTube's image server, `i.ytimg.com`, which receives the clip identifier and normal connection information such as your IP address.

Without an OpenRouter key, and in every free job, Chrome's built-in translator translates captions on your device. Chrome downloads any needed language packs from Google. Redub downloads the Thai voice model from Hugging Face when you choose to download the voice. Hugging Face and its download infrastructure receive the model request and normal connection information such as your IP address. Redub does not send them clip details or caption text.

Without an OpenRouter key, and in free jobs, Redub sends nothing to OpenRouter.

Redub stores settings, recent clip details, captions, translations, dubbed audio and the voice model in the browser profile. You can remove dubbed clips in the library and delete the downloaded voice in settings. Removing the extension clears its local extension storage.

## Your own OpenRouter key (optional, paid)

Better voices need an OpenRouter key that you create and save in the settings. You pay OpenRouter for what you use. Redub receives no payment and no copy of your requests.

When you start a paid job, your browser sends these to OpenRouter:

- caption text, the clip's title and the channel name, for translation (a clip with Thai captions is not translated);
- the Thai text to speak, for the voice.

OpenRouter passes them to the provider of the model (Google for the Gemini voices and the default translation model). Their own privacy terms apply. OpenRouter also receives your key and normal connection information such as your IP address. When you save the key, and when you open the settings while a key is saved, Redub asks OpenRouter for the key's spending limit.

While a key is saved, Redub also reads OpenRouter's public price list, about once an hour while it is needed, to show what a job costs. That request carries no key and nothing about a clip. OpenRouter receives normal connection information such as your IP address.

**Where the key is kept.** It is kept unencrypted in this Chrome profile, in the extension's own database. Anyone with access to the profile may be able to read it. YouTube pages cannot read it, and Redub never sends it to the Redub service. It is sent only to `openrouter.ai`.

**Permission.** Chrome asks you to allow `openrouter.ai` when you save a key, not at install. The extension needs it to reach OpenRouter.

**Removing the key.** In the settings, under **Better voices**, press **Remove key**. The key still works at OpenRouter until you delete it there as well. Dubs you already made stay and still play.

## Optional Redub service

Redub looks for a service on this computer even if you never connected one: when the extension is installed or updated, and when it is used, it asks `127.0.0.1:17342` whether a Redub service answers. This request stays on your computer. Choosing **Stop using the service** in the settings stops it.

If you connect a service, Redub sends it clip identifiers, job settings and available captions for the work you request. With the captions it sends the title, channel name and duration of the clip. The service can fetch captions and, for features that need it, original audio from YouTube. Its library and provider credentials are stored on the machine running the service. The service can be on your computer or at an address you choose.

Provider choices determine what leaves that machine. OpenRouter, Claude and Gemini can receive caption text and clip context for translation. Edge voices send Thai text to Microsoft. Paid OpenRouter voices send Thai text to OpenRouter. The listen-direction setting can also send original audio, original-language captions and clip context to OpenRouter. Local NLLB translation and Piper synthesis run on the service machine. Installing optional features downloads their packages and models.
