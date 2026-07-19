# Invoice Template — Reference Specification

The two files in this folder are the **visual specification** for the generated PDF tax invoice.
They are the reference Murtuza signs off on.

- `Carnet_MMM_Invoice_Template.docx` — editable source, with `{{placeholder}}` merge fields.
- `Carnet_MMM_Invoice_Template.pdf` — rendered reference. Diff generated output against this by eye.

## These files are never read at runtime

Nothing in `src/` opens this folder. There is no docx parser, no template engine, and no
headless renderer in the dependency tree. The PDF is drawn programmatically with pdfkit.

Runtime assets live elsewhere and **are** read at runtime:

| Asset | Path |
|---|---|
| Logo | `src/assets/invoice/logo_cm.png` |
| Fonts | `src/assets/fonts/Poppins-Regular.ttf`, `src/assets/fonts/Poppins-SemiBold.ttf` |

## The implementation

`src/modules/order/invoice.service.js`

**Any change to the template must be mirrored in that file, and vice versa.** The two are kept in
sync by hand — there is no build step that derives one from the other. A template edit that isn't
mirrored produces an invoice that no longer matches what the client approved.

## Placeholder conventions

The `{{#items}}` / `{{/items}}` rows in the docx are **loop markers only**. They show a human
where the line-item repeat begins and ends. They must never be rendered into output.

## Layout constants

Page is A4 (595.28 x 841.89 pt) with 36 pt margins, giving a 523 pt content width running from
x=36 to x=559. Item-table column offsets, the colour palette, and font sizes are all defined as
constants at the top of `invoice.service.js`. Colours are declared in a single exported object;
no hex value appears anywhere else in the codebase.

## GST-inclusive pricing, and what follows from it

Line prices are **GST-inclusive**. Tax is extracted from the line value
(`taxable = gross × 100 / (100 + rate)`), never added on top. This is forced by the order schema —
`total` is `subtotal + delivery - discount`, with no tax term — and is correct for Indian retail,
where MRP is inclusive of all taxes under Legal Metrology.

Two known implications. Both are recorded here deliberately; neither is fixed:

- **Revenue reporting overstates the business.** The admin dashboard (A02) counts GST-inclusive
  order totals as revenue. A portion of every order is tax collected on the government's behalf,
  not income, so those figures will not reconcile with the CA's.
- **B2B/wholesale is conventionally quoted ex-GST.** If the Bulk Zone ever quotes ex-GST, that is
  a different calculation and needs a per-order flag. Not in scope.

Three values are unverified and pending confirmation from the store's accountant, each marked with
a comment at its site in `invoice.service.js`: the GST-inclusive assumption above, the `4820` HSN
fallback, and the 18% rate fallback.

## Regenerating a preview

    npm run invoice:preview

Renders mock orders to `tmp/` without touching MongoDB, R2, or any production environment.
