# PiFi's site

The public site: a landing page and the docs. It is an [Astro](https://astro.build) [Starlight](https://starlight.astro.build) site with its own dependencies (outside the pnpm workspace, so the product's installs and CI never load them).

- **Docs are not copied.** `src/content.config.ts` renders `docs/*.md` and the module READMEs in place: each file's first heading is its title, and relative links become site links (other docs) or GitHub links (anything else). `src/docs-sources.ts` is the sidebar; a new doc must be added there or the link check fails.
- **Release facts come from the repository.** The version and install command are read from `package.json` and `scripts/build-npm.mjs` at build time.
- **Screenshots and clips come from a seeded demo**, never from a real deployment: `capture/demo-stack.ts` starts a coordinator, two hosts running real Pi against a scripted mock model (with a demo plugin and adapter), and made-up projects, issues and pull requests from a fake Git provider. `capture/capture.ts` signs a browser in and writes `src/assets/screens/*-{light,dark}.png`; `capture/record.ts` records the landing page's walkthrough clips (dark only, with WebVTT captions, at most 6 MB each) to `public/media/`.
- **Regeneration is reproducible and never in the development loop.** A capture replaces a committed screenshot only when more than 0.1% of its pixels differ, so running it twice changes nothing. `.github/workflows/site-capture.yml` runs it for a release tag or by hand (`gh workflow run site-capture.yml`, `-f videos=true` for the clips) and opens a pull request into `dev`; nothing in `ci.yml`, the pre-push hook or the deploy scripts waits for it. `scripts/docs-drift.sh` (run by `promote.sh`) lists features since the last release that touched no docs.

```sh
pnpm install            # in site/
pnpm build              # dist/
pnpm check              # links and anchors, then axe (WCAG 2 A/AA) in light and dark, and no-JS reading
pnpm dev                # local preview with reload

# Screenshots and clips: build the product first (needs Pi on PATH and Playwright's Chromium).
(cd .. && pnpm build) && pnpm capture   # all shots, or: pnpm capture board ask
pnpm record                              # all clips, or: pnpm record answer
node capture/demo-stack.ts   # or keep the demo running to look around; it prints a sign-in token
```

CI (`.github/workflows/site.yml`) builds and checks the site on every push that touches it, and deploys it to Cloudflare Pages: `main` is production, every other branch (`dev` included) gets `<branch>.pifi-site.pages.dev`.
