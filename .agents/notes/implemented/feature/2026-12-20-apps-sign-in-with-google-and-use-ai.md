# Agent Note: Apps sign in with Google, X or Apple and use Æven's AI

Status: implemented

English | [中文](2026-12-20-apps-sign-in-with-google-and-use-ai.zh.md)

## Problem

A calorie tracker that reads a meal's calories from its photo could not be made from one sentence. The guide sent every AI feature to an outside service whose key the person had to fetch, and a key needs a server function. An app's sign-in screen could offer a mailed link or one button to Æven's page; Google and X were a second press on that page.

## Decision

- **An app's button names its provider.** `signIn({ with: 'google' })`, `'x'` or `'apple'` adds `provider` to the request for `/apps/authorize`. The sign-in screens start that provider for a signed-out reader, once per `state`. Coming back without signing in shows every way in instead of starting it again. The provider still signs the reader in to Æven, so an app needs no Google or X registration of its own.
- **AI needs a sign-in and no key.** `askAI` and `askAIForData` call `<database address>/ai/v1/ask` with the app's token. The API runs `Aeven-1.0-Flash`, which reads pictures, through the same gateway as a chat. The app's owner pays, as [a later note](2026-12-20-app-owners-pay-for-ai-and-bots-reach-app-data.md) decides, and the sign-in asks nothing about AI.
- **The server chooses the model and the limits:** 100 questions a day for each person and app, four pictures in a question, and 4,096 tokens of answer. An app's page chooses the words only.
- **The helper makes pictures small.** In a browser it draws them at most 1,280 pixels large; on a phone the picker's `quality` does it, so the Android base app needs no new native package.
- **The guide says to build the whole app from one sentence,** with the sign-in, the database and the AI the sentence implies, without asking whether to add them.

## Alternatives considered

- **A Google and X registration per app.** Each owner would have to set up developer accounts, and there would be no Æven account to count a person's questions by.
- **Offering the model address of the chat to apps.** An app's token would then reach every model and setting on the person's credit.

## Consequences

- AI in an app needs a sign-in and the owner's credit; the guide asks for a way to do it by hand as well.
- Phone apps have no sign-in by mailed link; their email button opens Æven's page.
- `servers/node` holds the route; it is deployed before a Host that ships this guide.
