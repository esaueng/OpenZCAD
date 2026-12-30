# Buying a printed library part

The model library's single parts have a **Buy this print from Esau Labs** button. It sends the part, at the dimensions on screen, to [Esau Labs](https://esaulabs.com), which prices, sells, prints and ships it. The six Printables designs link to their own shop pages instead. Assemblies have no button: each is several parts.

1. The browser exports the settled solid as STEP, with the checks a download has, and posts it to `POST /api/print-orders?model=<library path>` (`apps/web/src/lib/printOrder.ts`).
2. The Worker (`apps/web/worker/printOrders.ts`) allows 10 requests a minute per address and 4 MiB per file, and accepts only a library part with valid dimensions. The browser names every dimension, and a request with one missing or unknown is refused: the page is from a version that knows the part differently. The Worker writes the name, file name and link itself. The link names every dimension too, so it reopens the same part even if a default changes later.
3. It calls `createPart` on `ZcadParts`, an entrypoint of the `esaulabs` Worker that only Workers in the same Cloudflare account can reach (the `ESAULABS` service binding). Esau Labs stores the file, checks everything again and answers with the path of an order page.
4. The browser opens that page. Esau Labs measures and slices the stored file for the price and takes payment. OpenZCAD keeps nothing and learns nothing about the order.

The button shows only on the hosted web app (`printOrdersOpen`). Self-hosted deployments, Previews and local development have no shop binding and no button, and their route answers 503. The desktop, iPhone and iPad apps have no button.

## Deploying

Deploy an `esaulabs` version that exports `ZcadParts` before the first OpenZCAD version that binds it, and keep that entrypoint for as long as either channel binds it. Without it the button shows but every order fails. `scripts/validate-deployment-config.mjs` checks the binding on both channels.

`createPart`'s arguments and answer are the contract between the two repositories. Esau Labs must keep accepting what an older OpenZCAD sends: `beta` and `stable` run different versions.
