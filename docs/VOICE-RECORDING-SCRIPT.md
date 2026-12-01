# Voice recording script (for VOICE_SAMPLE_PATH)

Record ONE take, 15-20 seconds, in a quiet room. Speak naturally, like
talking to a friend - not a radio-announcer voice. A slight smile adds
warmth that carries into the replicated voice. Nepali sample for Nepali
calls: the accent transfers from the sample.

Get the speaker's clear permission first - this becomes the public
voice of the business on live calls.

## Script (Nepali, ~18 seconds at a natural pace)

नमस्ते! म तपाईंलाई सहयोग गर्न यहाँ छु। तपाईंको अर्डर भोलि बिहान दश बजे
डेलिभर हुन्छ, मूल्य जम्मा दुई हजार पाँच सय रुपैयाँ हो। केही समस्या भए
मलाई भन्नुस् है, म तुरुन्तै मिलाइदिन्छु। धन्यवाद, तपाईंको दिन शुभ रहोस्!

Why this script: greeting, a statement with a time and a price (numbers
are the hardest part), a question, reassurance, and a warm close - the
full range the agent needs on real calls, including the English loanwords
(अर्डर, डेलिभर) customers actually use.

## After recording

Send the file as-is (voice note, MP3 or WAV). The server loader accepts
WAV or raw PCM, converts to 24 kHz PCM automatically, and rejects
recordings shorter than ~8s or longer than ~25s at startup with a clear
error. Set VOICE_SAMPLE_PATH in .env and restart.
