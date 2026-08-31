# SerialWorks

SerialWorks is a browser-based barcode and QR label generation application designed for serial-numbered label operations. It provides batch serial generation, duplicate-range protection, barcode/QR rendering, print-ready PDF output, CSV export, generation history, and configurable label/print settings.

## Technical stack

- **HTML5** — application structure and UI markup.
- **CSS3** — layout, responsive behavior, theming, components, animations, and print-oriented UI styling.
- **Vanilla JavaScript (ES6+)** — application state, navigation, validation, serial allocation, rendering, persistence, history, PDF/CSV/print actions, and UI interactions.
- **Canvas API** — renders labels, barcode graphics, QR graphics, registration marks, and human-readable serial text.
- **IndexedDB** — browser-side persistence for settings, generation history, and reserved serial ranges when running as a normal standalone web page.
- **JsBarcode 3.12.3** — CODE128 barcode generation.
- **QRCode 1.5.0** — QR-code generation.
- **jsPDF 2.5.1** — PDF generation/export.
- **JSZip 3.10.1** — loaded as a client-side utility dependency (the current application does not use it in the main generation flow).
- **Google Fonts** — Oswald, Inter, and JetBrains Mono.

## Project structure

```text
SerialWorks/
├── index.html    # UI structure and external library imports
├── styles.css    # all application styling
├── app.js        # application logic
└── README.md     # technical documentation and use case
```

## Proper use case

SerialWorks is intended for organizations that need to create and manage batches of uniquely numbered physical labels. A typical workflow is:

1. Define an organization/product prefix and batch number.
2. Choose a starting serial and number of labels.
3. Select a physical label size.
4. Choose what the QR code should contain: serial-only, structured JSON, or a custom template.
5. Optionally configure company name, logo, typography, margins, barcode height, registration marks, and print profile.
6. Generate the batch. SerialWorks checks the requested range against previously reserved ranges before rendering.
7. Export the resulting labels as a PDF, print the batch, or export serial metadata as CSV.
8. Use History to regenerate PDFs or review/delete history records. Reserved ranges remain protected even if a history record is deleted.

### Example operational scenario

A warehouse, manufacturer, logistics team, or product operation can assign a prefix such as `AAARAP`, a batch such as `001`, and generate a sequence such as:

```text
AAARAP0010000001
AAARAP0010000002
AAARAP0010000003
...
```

Each generated label can contain a CODE128 barcode, human-readable serial text, and a QR code. This makes the output suitable for inventory identification, asset labeling, warehouse operations, packaging, internal tracking, and other serial-numbered physical-label workflows.

## Important implementation details

### Duplicate prevention

SerialWorks stores used serial intervals by `prefix + batch`. Before generating a batch, it checks the requested start/end interval for overlap. Overlapping ranges are rejected and the UI can suggest the next available serial. This is the core mechanism used to avoid accidental duplicate serial generation.

### Print quality

Barcode rendering deliberately avoids stretching a small barcode image after generation. The application calculates a native module width and renders the barcode directly at an appropriate size. This is especially important for thermal printing, where ink/thermal-dot spread can reduce the separation between bars.

### Storage model

The application is client-side. It does not require a backend database. Settings, history, and reserved ranges are persisted in the browser through IndexedDB when opened normally. The original application also contains a `window.storage` adapter path for environments that provide that storage API.

### Output

- PDF: one generated label per PDF page using the selected physical dimensions.
- CSV: serial, prefix, batch, sequence number, generation timestamp, and notes.
- Print: thermal one-label-per-page mode or sheet/grid mode.

## Running locally

Because the application loads third-party libraries from cdnjs, an internet connection is normally required unless those dependencies are self-hosted. The simplest setup is to serve the folder with any static HTTP server.

For example, with Python installed:

```bash
python -m http.server 8000
```

Then open `http://localhost:8000` in a browser.

You can also deploy the folder as a static website on services such as Vercel, Netlify, GitHub Pages, or another static hosting provider.

## Architecture

The application is intentionally framework-free. `index.html` owns the DOM structure, `styles.css` owns presentation, and `app.js` owns behavior/state. This separation makes the project easier to maintain and showcase while preserving the original browser-only architecture.

## Limitations

- Serial allocation is local to the browser/device rather than centralized across multiple users.
- The third-party barcode/QR/PDF libraries are loaded from CDN URLs.
- For a multi-user production inventory system, a backend database and server-side serial reservation mechanism would be preferable.
- JSZip is currently loaded but is not part of the primary active generation workflow.
