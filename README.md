# DLP Grab

Download YouTube videos as high quality MP4 or MP3 with
[yt-dlp](https://github.com/yt-dlp/yt-dlp) and ffmpeg.

Pages URL: https://ac1dst4r.github.io/dlp-grab/

## Run

```bash
npm install
npm start
```

The app listens on port 3000 by default. Set `PORT` to change it.

yt-dlp needs a JavaScript runtime for YouTube's challenges. This project passes
`--js-runtimes node`, so Node.js must be installed, and the solver package
`yt-dlp-ejs` must be installed for the same Python as yt-dlp
(`python3 -m pip install yt-dlp-ejs`).

## Settings

| Variable | What it does |
| --- | --- |
| `PORT` | Port to listen on. Default: `3000`. |
| `YTDLP_PATH` | Path to the yt-dlp binary. Default: `~/.local/bin/yt-dlp`, then common system paths. |
| `YTDLP_COOKIES` | A path to a cookies file, or the cookie text itself. Use the text form to save it as a project secret. |
| `ALLOWED_ORIGIN` | Value for the `Access-Control-Allow-Origin` header. Default: `*`. Set it to your Pages URL in production. |

`YTDLP_COOKIES` examples:

- File path: `/srv/cookies.txt`
- Netscape cookie text, with real newlines or escaped `\n` and `\t`.
  Tabs separate the fields. If the header line is missing, the server adds it.

## GitHub Pages (static front end)

GitHub Pages only serves static files. Downloads need the Node server, because
yt-dlp and ffmpeg run there. The page can live on Pages while the API runs on
any host that supports Node. Right now the Pages copy has no API host set, so
the Fetch button shows a message that says so.

How it is wired:

1. Run the Node server on a Node host and note its public URL, for example
   `https://dlp-grab-api.example.com`.
2. In the GitHub repo, open Settings -> Secrets and variables -> Actions ->
   Variables, and add a repository variable named `DLP_API_BASE` with that URL.
3. Rerun the Pages workflow (Actions -> Deploy GitHub Pages -> Run workflow).
   The workflow writes the URL into `public/config.js` and deploys `public/`.

The server allows cross-origin requests. Set `ALLOWED_ORIGIN` to the Pages
origin (`https://ac1dst4r.github.io`) to lock it down.

You can also build the static copy by hand into `docs/`:

```bash
DLP_API_BASE=https://your-api-host.example.com npm run pages
```

If `DLP_API_BASE` is empty, the Pages copy shows an error when you click Fetch,
because there is no API on `github.io`.
