# ChatSpark

## Run on your computer (Node 18 or newer)
    npm install
    npm start
Open http://localhost:3000 in two browser windows to chat with yourself.
(Tip: the Report button and 3-strike ban will also affect your own testing.
Restart the server to clear bans.)

## Put it online (Render)
1. Upload this folder to a GitHub repository.
2. Render: New > Web Service > choose the repository.
3. Build command: npm install     Start command: npm start
Use one instance only: matching and bans live in that server's memory.
A restart or sleep (free plans sleep when idle) clears all bans.
On a different host behind one proxy, set the variable TRUST_PROXY=1.

## Where to change things
- Blocked words:            server.js, BAD_WORDS
- Personal info rules:      server.js, PERSONAL_INFO_PATTERNS
- Game questions:           server.js, TRUTHS / DARES / WOULD_YOU_RATHER
- Ban length, strikes:      server.js, SETTINGS
- Colours and wallpapers:   public/style.css, Themes
- Ads:                      public/index.html, search "AD SLOT"

## Ads
Google does not allow its ads on screens mainly used for private chat,
so the top banner is hidden during a live chat. Keep it that way for AdSense.
https://services.google.com/fh/files/misc/2024_publisher_policies_recap_adsense.pdf
Ads may also need a consent notice and an updated privacy policy.

## Before you launch: limits to know
- The 18+ box is self-declared. It does not verify age.
- Filters can be bypassed and sometimes block innocent text.
- One report bans an IP for 24 hours. Mobile networks share IPs, so this can
  block innocent people, and someone can misuse the button.
- No chat logs means you cannot review a complaint afterwards.
- Make sure support@chatspark.app is an address you really own.
- Ask a lawyer about the rules in your country. No code is "100% legally safe".
