// Websites, built so that small models can do them well.
//
// Left alone, a 7B model plans "initialize project, style the header, …", picks Arial and a blue bar, and puts
// three bullet points under "Our Services". Big models need less help, but get the same steps.
// So for a new website:
//  1. The model writes a short design brief (colours, fonts, headline, which sections). We suggest a few
//     palettes, font pairs and moods, picked at random, so two sites for the same kind of business differ.
//  2. We check the brief (banned fonts, missing colours) and fix what's wrong.
//  3. We lay out the steps ourselves: header and look, hero, one step per section, contact and footer.
//     Every step says which files to write and describes a good version of that section; most sections
//     have several layouts to pick from.
// Nothing about the look is pre-made: the model writes all of the CSS and markup.
'use strict';

const BANNED_FONTS = ['inter', 'roboto', 'arial', 'open sans', 'lato', 'poppins', 'montserrat', 'space grotesk', 'helvetica', 'system-ui'];
const FILLER = /welcome to|vitajte|willkommen|\byour \w+,? our \w+|our priority|elevate|unlock|cutting[- ]edge|seamless|state[- ]of[- ]the[- ]art|we care|your (trusted )?partner|excellence/i;

const MOODS = ['warm and personal', 'crisp and precise', 'editorial, like a good magazine', 'quiet and premium', 'friendly and soft',
  'bold and graphic', 'natural and earthy', 'airy and light', 'classic and trustworthy', 'playful but tidy', 'strict Swiss grid', 'calm and spacious'];

const FONT_PAIRS = [['DM Serif Display', 'DM Sans'], ['Bricolage Grotesque', 'Figtree'], ['Libre Caslon Text', 'Work Sans'], ['Cormorant Garamond', 'Karla'],
  ['Syne', 'Outfit'], ['Young Serif', 'Plus Jakarta Sans'], ['Epilogue', 'Literata'], ['Unbounded', 'Onest'], ['Gloock', 'Albert Sans'],
  ['Newsreader', 'Public Sans'], ['Zilla Slab', 'IBM Plex Sans'], ['Familjen Grotesk', 'Spectral'], ['Red Hat Display', 'Red Hat Text'],
  ['Schibsted Grotesk', 'Crimson Pro'], ['Hanken Grotesk', 'Petrona'], ['Lora', 'Nunito Sans'], ['Archivo', 'Source Serif 4'], ['Fraunces', 'Instrument Sans']];

// background, text, primary, accent, surface. Muted, readable, none of them neon.
const PALETTES = [
  ['sage', '#f7f8f5', '#1f2a24', '#2f5d50', '#d9a441', '#e8eee8'],
  ['harbour', '#f5f7fa', '#14213d', '#1f4e79', '#e07a5f', '#e6ecf3'],
  ['ink and lemon', '#fbfbf7', '#111111', '#1b1b1b', '#e6c229', '#f0efe7'],
  ['plum', '#faf7f8', '#2a1f2d', '#5b2a4e', '#c99b5a', '#f1e9ee'],
  ['forest', '#f4f2ec', '#1d2a1f', '#2e5e3e', '#7aa6c2', '#e6e2d6'],
  ['clinic teal', '#f4fafa', '#0f2a2e', '#0f766e', '#f2a65a', '#e3f1f0'],
  ['charcoal and coral (dark)', '#16181d', '#eef0f3', '#f26a4b', '#9ad1c8', '#20242b'],
  ['navy and brass', '#f6f5f1', '#0e1b2c', '#13294b', '#b8893c', '#e9e6dd'],
  ['tomato and ink', '#fafafa', '#161616', '#c8102e', '#1d3557', '#efefef'],
  ['mint and graphite', '#f3f7f5', '#22272b', '#3a7d6b', '#ff8a5c', '#e2ece7'],
  ['sky and sand', '#fbfaf6', '#1b2733', '#2b6cb0', '#e9b872', '#eef3f8'],
  ['olive', '#f6f4ee', '#23231f', '#5a6332', '#c9a227', '#e9e6da'],
  ['night garden (dark)', '#0f1714', '#e8efe9', '#7fb89a', '#e3b55b', '#18231e'],
  ['deep sea', '#f2f6f8', '#0b2533', '#145c7a', '#f4b942', '#dfeaf0'],
  ['berry', '#fcf8f9', '#2a1520', '#8e2c48', '#2f6f6a', '#f3e6ea'],
  ['slate and lime', '#f5f6f4', '#1e2224', '#2f3a40', '#9cbf3f', '#e5e8e3'],
];

// A site's own look beyond colours and fonts: one set of details used on the whole page. Most of it is CSS, so a
// small model can't forget it; the rule tells the model the rest. Picked by the brief's mood, else at random.
const SIGNATURES = {
  editorial: {
    match: /editorial|magazine|classic|precise|crisp|trust|swiss|strict/i,
    rule: 'Editorial: sections are separated by thin rules and every section heading gets a number above it (the CSS adds the numbers: never write them). Headings are left-aligned, there is a lot of white space, and lists are rows divided by thin border-line lines rather than rounded cards.',
    theme: '  --radius-lg: .375rem;\n  --radius-xl: .5rem;\n  --radius-2xl: .75rem;',
    css: `main { counter-reset: part; }
main > section + section { border-top: 1px solid var(--color-line); }
main > section:not(#top) h2:first-of-type::before { counter-increment: part; content: counter(part, decimal-leading-zero); display: block; margin-bottom: 1.25rem; font: 600 .8rem/1 var(--font-body); letter-spacing: .25em; color: var(--color-primary); }
main > section.bg-primary h2:first-of-type::before { color: inherit; opacity: .75; }`,
  },
  layered: {
    match: /premium|quiet|calm|spacious|modern|elegant/i,
    rule: 'Layered: every section slides over the one before it like a sheet with big rounded top corners (the CSS does this). Inside the sections, calm cards with rounded-2xl corners, soft borders and plenty of space.',
    theme: '  --radius-lg: .75rem;\n  --radius-xl: 1.25rem;\n  --radius-2xl: 1.75rem;',
    css: `main > section:not(#top) { position: relative; border-radius: 2.25rem 2.25rem 0 0; margin-top: -2.25rem; box-shadow: 0 -1px 0 var(--color-line), 0 -28px 50px -36px color-mix(in srgb, var(--color-ink) 45%, transparent); }
@media (min-width: 768px) { main > section:not(#top) { border-radius: 3.5rem 3.5rem 0 0; margin-top: -3.5rem; } }`,
  },
  soft: {
    match: /warm|friendly|soft|playful|natural|earthy|cosy|cozy|home/i,
    rule: 'Soft and round: pill-shaped buttons (rounded-full), cards with rounded-3xl corners. The picture panel in the hero becomes an arch and a short rounded bar in the accent colour sits under each section heading (the CSS adds it).',
    theme: '  --radius-lg: 1rem;\n  --radius-xl: 1.5rem;\n  --radius-2xl: 2rem;\n  --radius-3xl: 2.5rem;',
    css: `main > section:not(#top) h2:first-of-type::after { content: ''; display: block; width: 2.75rem; height: .375rem; border-radius: 999px; background: var(--color-accent); margin-top: 1.1rem; }
main > section .text-center h2::after, main > section h2.text-center::after { margin-inline: auto; }
#top .bg-surface:has(svg):not(:has(p, h1, h2, h3, a, button, img, ul)), #top .photo:not(.grid > .photo) { border-radius: 999px 999px 2rem 2rem; }`,
  },
  graphic: {
    match: /bold|graphic|loud|confident|sport|industrial/i,
    rule: 'Bold and graphic: confident headings, a small uppercase label above each section heading (text-xs font-semibold uppercase tracking-[0.2em] text-primary, on a primary background text-on-primary), square corners (rounded-sm) and solid blocks of colour instead of soft shadows. A thick bar in the accent colour sits under each section heading (the CSS adds it).',
    theme: '  --radius-sm: .125rem;\n  --radius-lg: .25rem;\n  --radius-xl: .25rem;\n  --radius-2xl: .375rem;',
    css: `@layer base { h1, h2 { letter-spacing: -0.035em; } }
main > section:not(#top) h2:first-of-type::after { content: ''; display: block; width: 4rem; height: .4rem; background: var(--color-accent); margin-top: 1.25rem; }
main > section .text-center h2::after, main > section h2.text-center::after { margin-inline: auto; }`,
  },
  airy: {
    match: /airy|light|fresh|clean|minimal/i,
    rule: 'Light and airy: thin 1px border-line borders, a lot of space, a small uppercase label in text-muted above each section heading (text-xs uppercase tracking-[0.2em]), rounded-xl corners and no heavy shadows. Sections in the surface colour get a faint dot pattern (the CSS adds it).',
    theme: '  --radius-lg: .625rem;\n  --radius-xl: .875rem;\n  --radius-2xl: 1.25rem;',
    css: `main > section.bg-surface { background-image: radial-gradient(color-mix(in srgb, var(--color-ink) 10%, transparent) 1px, transparent 1.5px); background-size: 22px 22px; }`,
  },
};
// What the last sites used, so the next one looks different (signatures and layouts; set by the chat)
let recent = new Set();
function useHistory(list) { recent = new Set(Array.isArray(list) ? list : []); }
const lookKey = (v) => String(v).slice(0, 48);
/** The ones not used lately, unless that leaves nothing. */
const fresh = (list) => { const f = list.filter((x) => !recent.has(lookKey(x))); return f.length ? f : list; };
/** What this site used, to remember for the next one. */
function historyOf(brief, list) { return [brief.signature, ...list.filter((x) => x.variant && x.kind !== 'prices').map((x) => x.variant)].filter(Boolean).map(lookKey); }
const signatureFor = (mood, rnd = Math.random) => {
  const fit = Object.keys(SIGNATURES).filter((k) => SIGNATURES[k].match.test(mood || ''));
  return fit.length ? one(fresh(fit), rnd) : one(fresh(Object.keys(SIGNATURES)), rnd);
};

// Ready-made parts every React site gets. They carry the details a small model gets wrong (a photo frame that looks
// designed, a moving strip, a sentence that lights up word by word), so the model only places them.
const KIT = {
  'src/components/Photo.jsx': `// A place for a real photo. Until there is one, a frame in the site's colours says which picture belongs here.
// To use your own: put the file in public/ and add src, e.g. <Photo src="/shop.jpg" label="The shop from the street" />
export default function Photo({ src, label = '', ratio = '4/3', className = '' }) {
  const aspect = ratio === 'auto' ? undefined : String(ratio).replace(':', '/');
  if (src) {
    return <img src={src} alt={label} loading="lazy" className={'photo ' + className} style={{ aspectRatio: aspect }} />;
  }
  return (
    <figure className={'photo photo-empty ' + className} style={{ aspectRatio: aspect }} role="img" aria-label={label}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
        <circle cx="12" cy="13" r="3" />
      </svg>
      {label && <figcaption>{label}</figcaption>}
    </figure>
  );
}
`,
  'src/components/Marquee.jsx': `// A strip of words that slowly moves sideways. It stands still for people who turn motion off.
export default function Marquee({ items = [], className = '' }) {
  if (!items.length) return null;
  const row = [...items, ...items];
  return (
    <div className={'marquee ' + className} aria-hidden="true">
      <div className="marquee-track">
        {row.map((item, i) => <span key={i}>{item}</span>)}
      </div>
    </div>
  );
}
`,
  'src/components/Statement.jsx': `// One big sentence. As it scrolls into view its words light up one after another.
export default function Statement({ text = '', className = '' }) {
  const words = String(text).split(/\\s+/).filter(Boolean);
  return (
    <p className={'statement ' + className}>
      {words.map((word, i) => (
        <span key={i} style={{ '--i': i, '--n': words.length }}>{word} </span>
      ))}
    </p>
  );
}
`,
};
const KIT_PARTS = Object.keys(KIT).map((p) => p.match(/(\w+)\.jsx$/)[1]);
const KIT_HELP = {
  Photo: {
    vite: "Photos: there are no real photos yet. Glazecode made a placeholder that looks designed and tells the owner which picture goes where: import Photo from './Photo.jsx'; then <Photo label=\"what this one picture shows, specific to this business, in the language of the site\" ratio=\"4/5\" className=\"rounded-2xl\" />. ratio is \"4/5\" (tall), \"1/1\", \"4/3\", \"16/9\", \"21/9\", or \"auto\" to fill a grid cell (then add h-full to className). Every Photo on the page shows a different picture. Never use <img>.",
    cdn: 'Photos: there are no real photos yet, so where one belongs put a designed placeholder: <figure class="photo photo-empty rounded-2xl" style="aspect-ratio: 4/5" role="img" aria-label="what the photo shows"><i data-lucide="camera"></i><figcaption>what this one picture shows, specific to this business</figcaption></figure>. Every one shows a different picture. Never use <img>.',
  },
  Marquee: {
    vite: "Moving strip: import Marquee from './Marquee.jsx'; then <Marquee items={['…', '…']} /> with 6 short things this business makes or does (one to three words each, in the language of the site).",
    cdn: 'Moving strip: <div class="marquee" aria-hidden="true"><div class="marquee-track"><span>…</span> … (6 short things this business makes or does, one to three words each, then the same 6 again)</div></div>.',
  },
  Statement: {
    vite: "Statement: import Statement from './Statement.jsx'; then <Statement text=\"…\" />: one or two sentences set very large that light up word by word as they scroll into view. Plain text, no HTML inside.",
    cdn: 'Statement: <p class="statement">one or two sentences set very large</p>.',
  },
};

// What each section is about. Variants are different good layouts; one is picked per site.
const SECTIONS = {
  hero: {
    title: 'Hero with the headline and the main action',
    // the first screen has one message and one action; no boxes, badges or cards in it
    variants: [
      'A split hero: on one side the headline (h1), one sentence on what the business offers and for whom, a primary button for the main action and a secondary text link, then one quiet line of facts in text-muted (opening hours · phone as a tel: link). On the other side a Photo of the most typical scene of this business (ratio="4/5", className="rounded-[2rem]"). Side by side on desktop, stacked on phones.',
      'A typographic hero: a very large headline (h1) across the full width, below it one sentence, the primary button and a secondary link, then one quiet line of facts in text-muted (opening hours · phone as a tel: link). Behind it a calm band in the surface colour; on wide screens one very large lucide icon of the business (size={320} strokeWidth={0.75}) sits faintly at the right edge (text-primary opacity-10, aria-hidden).',
      'A panel hero: a big rounded panel in the primary colour with light text: headline (h1), one sentence and two buttons. Under the panel one quiet line of facts in text-muted (opening hours · where · phone as a tel: link).',
      'A collage hero: on one side the headline (h1), one sentence on what the business offers and for whom, the primary button and a secondary text link, then one quiet line of facts in text-muted. On the other side three different Photos in a grid (grid grid-cols-2 gap-4): a tall one spanning two rows (ratio="auto", className="row-span-2 h-full rounded-2xl") and two square ones (ratio="1/1", className="rounded-2xl"). Side by side on desktop, stacked on phones.',
      'A wide photo hero: on wide screens two columns, the headline (h1) very large on the left and on the right, aligned to its bottom, one sentence, the primary button and a text link. Under both, a wide Photo across the whole container (ratio="21/9", className="mt-12 rounded-[2rem]") of this business at its best moment.',
      'An editorial hero: a small uppercase label (text-sm tracking-[0.2em]) saying what and where, then the headline (h1) very large across two lines. On wide screens a narrow column to its right holds one sentence, the primary button and a text link. Under it all, a thin border-line rule and a row of three short facts, each a word or number in font-head text-3xl with a small label in text-muted under it (for example since when, where, opening hours).',
    ],
  },
  services: {
    title: 'Services',
    variants: [
      'A grid of 4-6 services. Each: a small inline SVG line icon that fits the service, the name (h3) and one useful sentence. Not all cards the same: the first one spans two columns and has a little more text. Cards use the surface colour and a thin line border, no heavy shadows.',
      'Services as rows: each row has the service name on the left (h3), one or two sentences in the middle and a short detail on the right (how long it takes, or who it is for). Rows are separated by thin lines; a heading and a short intro sit above. 4-6 services.',
      'Two columns: on the left the section heading and a short paragraph that stays in view while scrolling (position: sticky); on the right a list of 4-6 services, each with an inline SVG icon, name (h3) and one sentence.',
      'A bento grid of 4-5 services: on wide screens 3 columns; the first card spans two columns and two rows and has a Photo at its top (ratio="16/9", className="rounded-xl") above its name (h3) and two sentences; the other cards have an inline SVG icon, the name (h3) and one sentence. Cards are rounded-2xl with no shadows, in the surface colour (on a surface section, bg-bg).',
      'Services as a numbered list: each row starts with a big number (01, 02, …) in font-head text-4xl text-primary, then the service name (h3) and one or two sentences. Rows are separated by thin border-line lines and sit in two columns on wide screens. 4-6 services.',
    ],
  },
  about: {
    title: 'About',
    variants: [
      'Split: on one side 2 short paragraphs about the business: who runs it, since when and what makes it different; on the other a short list of plain facts (no cards, no icons) (for example since when, languages spoken, parking, accessibility). Facts that you made up are marked as examples.',
      'A large statement sentence in the heading font, then 2-3 short paragraphs in two columns below it, and a simple signature line with the owner\'s name and role (marked as an example).',
      'Split with a photo: on one side a Photo of the people at work (ratio="4/5", className="rounded-[2rem]"); on the other the section heading, 2 short paragraphs about who runs it, since when and what makes it different, and a signature line with the owner\'s name and role (marked as an example).',
      'The story as one big statement: a Statement of one or two sentences (at most 24 words) saying what this place is about, then under it two short paragraphs side by side and a wide Photo of the place (ratio="16/9", className="mt-12 rounded-2xl").',
      'The story in numbers: a row of three facts, each a big word or number in font-head text-5xl text-primary with a short label under it (for example the year it opened, what is made by hand each day, how many people work there; marked as examples), then two short paragraphs about the people and what makes the place different.',
    ],
  },
  team: {
    title: 'Team',
    variants: [
      '3-4 people. Each: a round avatar with the initials (no photos), name, role and one sentence. Names are clearly example names.',
      '3-4 people as portraits: each a Photo (ratio="4/5", className="rounded-2xl", the label naming who it shows at work), then the name (h3), the role and one sentence. Names are realistic example names for the country of the business, marked as examples.',
      'A short intro on the left and the people as a list on the right: initials avatar, name, role, one line about their focus. Names are clearly example names.',
    ],
  },
  prices: {
    title: 'Prices',
    variants: [
      'A clean price list: rows with the service, a dotted line filling the space (a flex-1 span with border-b border-dotted border-line mx-3 mb-1.5) and its price (example prices), grouped under 2 small headings, plus a short note (for example how to pay). No pricing cards with "Most popular" badges.',
    ],
  },
  reviews: {
    title: 'Reviews',
    variants: [
      'Two or three short quotes from customers in the heading font at text-xl md:text-2xl (not bigger), each with a first name and context in small body text. Add a small note that these are example texts to replace with real reviews. No star ratings or invented numbers.',
      'One big pull quote: a customer\'s words in the heading font at text-3xl md:text-4xl leading-snug with a large opening quotation mark in the accent colour, their first name and context under it; beside it on wide screens (below on phones) two shorter quotes in text-lg. A small note says these are example texts to replace with real reviews. No star ratings.',
    ],
  },
  faq: {
    title: 'Questions and answers',
    variants: [
      '4-5 real questions customers of this business ask, each in a <details> element with the question in <summary> and a short answer. Style the open and closed state; the section heading sits beside or above the list.',
    ],
  },
  projects: {
    title: 'Work',
    variants: [
      '3-4 examples of work as cards. Instead of photos, each card has a colour block made with CSS in the palette, with the project name, what was done and the result in one sentence.',
      '3-4 examples of work, each a Photo (ratio="4/3", className="rounded-2xl") with the project name (h3) and one sentence on what was done and the result under it. On wide screens two columns, the first one spanning both (ratio="21/9").',
    ],
  },
  gallery: {
    title: 'Gallery',
    variants: [
      'A gallery of 5 different Photos in a bento grid (grid grid-cols-2 md:grid-cols-4 gap-4 auto-rows-[11rem] md:auto-rows-[15rem]): the first spans two columns and two rows; every Photo has ratio="auto" and className="h-full rounded-2xl". A heading and one sentence above it.',
      'A gallery as a strip you can swipe: a heading and one sentence, then a row of 6 different Photos (ratio="3/4", className="w-64 md:w-80 shrink-0 snap-start rounded-2xl") in a flex gap-4 overflow-x-auto snap-x snap-mandatory row.',
    ],
  },
  contact: {
    title: 'Contact section and footer',
    variants: [
      'First a closing Statement (at most 16 words) in the voice of this business, inviting people to come by or get in touch. Then contact as a split section: on one side the address, phone, e-mail (marked as examples) and the opening hours as a small table; on the other a form with labelled fields (name, phone or e-mail, message) and a submit button that shows a thank-you message without reloading. Then the footer: business name with one line about it, the section links in a column or a wrapping row, and © YEAR on its own line. Check that the whole page works on phones.',
      'Contact as a split section: on one side the address, phone, e-mail (marked as examples) and the opening hours as a small table; on the other a form with labelled fields (name, phone or e-mail, message) and a submit button that shows a thank-you message without reloading. Then the footer: business name with one line about it, the section links in a column or a wrapping row, and © YEAR on its own line. Check that the whole page works on phones.',
    ],
  },
};
const MIDDLE = ['services', 'about', 'team', 'prices', 'reviews', 'faq', 'projects', 'gallery'];
const ALIASES = { service: 'services', treatments: 'services', offer: 'services', menu: 'prices', pricing: 'prices', price: 'prices', 'about us': 'about', story: 'about', doctors: 'team', staff: 'team', people: 'team', testimonials: 'reviews', review: 'reviews', questions: 'faq', faqs: 'faq', portfolio: 'projects', work: 'projects', photos: 'gallery', pictures: 'gallery' };

// What kind of business, for the parts of the page that fit it (not for how it looks)
const KINDS = [
  ['food', /bak|bäck|brot|bread|pek[aá]r|caf[eé]|kaffee|coffee|kaviar|restaur|bistro|pizz|bar\b|konditor|cukr[aá]r|cake|kuchen|food|jedl/i, ['prices', 'gallery', 'about', 'reviews']],
  ['health', /clinic|klinik|doctor|arzt|ärzt|lekár|lékař|ambulan|dental|zub|praxis|physio|therap|medic|health|gesund|zdrav/i, ['services', 'team', 'prices', 'faq']],
  ['work', /photo|fot|design|artist|künstler|portfolio|architect|archit|studio|wedding|hochzeit|svadb/i, ['projects', 'about', 'reviews']],
  ['shop', /\b(e-?shop|shop|store|obchod\w*|predaj\w*|laden|geschäft|sklep\w*|boutique|zoo\w*|zverimex\w*|pet ?shop|tierhandlung|tierladen)\b/i, ['prices', 'about', 'reviews', 'faq']],
  ['trade', /plumb|install|electric|elektr|renov|repair|repar|clean|reinig|uprat|garden|garten|záhrad|roof|dach|stav|bau|maler|paint|auto|car\b|servis|werkstatt/i, ['services', 'projects', 'reviews', 'faq']],
];
const KIND_ICONS = { food: ['Croissant', 'Coffee', 'Utensils', 'Clock', 'MapPin', 'Phone'], health: ['Stethoscope', 'HeartPulse', 'CalendarCheck', 'Clock', 'MapPin', 'Phone'], work: ['Camera', 'Palette', 'Sparkles', 'Mail', 'MapPin', 'Phone'], trade: ['Wrench', 'Hammer', 'ShieldCheck', 'Clock', 'MapPin', 'Phone'], shop: ['ShoppingBag', 'Gift', 'Truck', 'Clock', 'MapPin', 'Phone'], other: ['Star', 'Check', 'Clock', 'MapPin', 'Phone', 'Mail'] };
const KIND_ACTION = { food: 'come by, or order ahead for the next day', health: 'book an appointment', work: 'ask for an offer or a date', trade: 'ask for a quote', shop: 'come by the shop, or ask whether something is in stock', other: 'get in touch' };
const kindIcons = (kind, text) => (/\b(dogs?|pes|psí\w*|psov|psa|hund\w*|pies|psy|cats?|mač\w*|katz\w*|koty?|pets?|zoo\w*|haustier\w*|tierhand\w*)\b/i.test(text) ? ['PawPrint', 'Bone', ...KIND_ICONS[kind || 'other'].slice(0, 4)] : KIND_ICONS[kind || 'other']);
const kindOf = (text) => {
  let best = null;
  for (const k of KINDS) {
    const m = k[1].exec(text);
    if (m && (!best || m.index < best.at)) best = { k, at: m.index };
  }
  return best ? best.k : ['other', null, ['services', 'about', 'reviews', 'faq']];
};
const PRODUCTS = 'What the shop sells: the products grouped under 2 or 3 small headings that fit this shop, each with its name, a one-line description and its example price aligned to the right, plus a short note (for example delivery, ordering or returns). No cards, no "Most popular" badges, no cart or checkout.';
const MENU = 'A menu, like a printed one: the products grouped under 2 or 3 small headings (for example bread, pastries, drinks), in two columns on wide screens. Each item is a row with the name, a dotted line filling the space between (a flex-1 span with border-b border-dotted border-line mx-3 mb-1.5) and the price, and a one-line description under it in text-muted. A short note at the end (ordering ahead, allergens). No cards, no "Most popular" badges.';

const pick = (list, n, rnd) => { const a = [...list]; const out = []; while (out.length < n && a.length) out.push(a.splice(Math.floor(rnd() * a.length), 1)[0]); return out; };
const one = (list, rnd) => list[Math.floor(rnd() * list.length)];

/** The system prompt for the brief, with suggestions picked for this site. */
function briefPrompt(rnd = Math.random, lang = '') {
  const moods = pick(MOODS, 2, rnd);
  const palettes = pick(PALETTES, 3, rnd);
  const fonts = pick(FONT_PAIRS, 3, rnd);
  const prompt = `You are the designer. Write a short design brief for the website the user asks for. A coding agent builds it afterwards, step by step.
First check that the user really wants a website or web page. If what they want is something else, such as a desktop program, a command-line tool, a script, or software that only works with websites (a scanner, a scraper, a checker), reply with only: NOT A WEBSITE
A business or a shop without more detail ("a dog shop") is a website.
Otherwise reply with exactly these lines and nothing else:
Name: the business's name as the user gave it, or a short fitting one (1 to 4 words)
Business: what it is, where, and who it is for (one line)
Mood: two or three words
Colours: background #hex, text #hex, primary #hex, accent #hex, surface #hex
Fonts: <heading font> + <body font> (both from Google Fonts)
Headline: the hero heading, specific to this business, at most 8 words
Sections: 3 to 5 of: ${MIDDLE.join(', ')} (in the order they appear; hero comes first and contact last on their own)
${lang && lang !== 'English' ? `Write Name, Business and Headline in ${lang}, the language of the website; everything else in English.\n` : ''}
Make it fit this business and feel designed, not generic. Take the look from this business's own world: the materials, tools and colours of what it makes, and the words its customers use. Unless this business really calls for it, avoid the looks every generated page has: cream with terracotta, near-black with one bright accent, the same rounded card everywhere. Before you answer, check whether this brief would fit any other business of the same kind, and change what is generic. For variety, lean towards a "${moods[0]}" or "${moods[1]}" mood if it suits.
Palettes you can take or adapt (background, text, primary, accent, surface):
${palettes.map((p) => `- ${p[0]}: ${p.slice(1).join(', ')}`).join('\n')}
Font pairs that would work: ${fonts.map((f) => f.join(' + ')).join('; ')}. Never Inter, Roboto, Arial, Open Sans, Lato, Poppins, Montserrat or Space Grotesk.
No neon colours and no purple-to-blue gradients. The headline says what this business does for people, in plain words; not a greeting and not a slogan.`;
  return { prompt, palettes, fonts };
}

/** The model read the request and says it isn't a website. A reply that has a brief in it counts as a brief. */
const refused = (text) => /^[\s"'*\x60]*not a website\b/i.test(String(text || '')) && !/^\W*(colours|headline|sections)\W*:/im.test(text);

const hexes = (s) => (String(s).match(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/gi) || []);
const line = (text, key) => { const m = String(text).match(new RegExp(`^\\s*[-*]*\\s*\\**${key}\\**\\s*:\\s*(.+)$`, 'im')); return m ? m[1].replace(/\*\*/g, '').trim() : ''; };

/** Read the brief and fix what's missing or not allowed. `suggested` is what briefPrompt offered. */
function parseBrief(text, suggested, rnd = Math.random) {
  const clean = String(text || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '');
  const notes = [];
  // colours: by role if the model named them, else in the order asked
  const colLine = line(clean, 'colou?rs?');
  const roles = ['background', 'text', 'primary', 'accent', 'surface'];
  let colours = {};
  for (const r of roles) { const m = colLine.match(new RegExp(`${r}\\s*:?\\s*(#[0-9a-f]{3,6})\\b`, 'i')) || colLine.match(new RegExp(`(#[0-9a-f]{3,6})\\s*\\(?\\s*${r}`, 'i')); if (m) colours[r] = m[1]; }
  const plain = hexes(colLine);
  roles.forEach((r, i) => { if (!colours[r] && plain[i]) colours[r] = plain[i]; });
  if (roles.some((r) => !colours[r])) {
    const p = (suggested && suggested.palettes && suggested.palettes[0]) || one(PALETTES, rnd);
    colours = Object.fromEntries(roles.map((r, i) => [r, p[i + 1]]));
    notes.push(`colours from the "${p[0]}" palette`);
  }
  colours = readable(colours, notes);
  // fonts: two names, neither of the overused ones
  let [head, body] = line(clean, 'fonts?').replace(/\(.*?\)/g, '').split(/\s*(?:\+|,|\/|&|\band\b)\s*/i).map((f) => f.replace(/^(?:headings?|body|text)?\s*(?:fonts?)?\s*[:\-–—]?\s*/i, '').replace(/["'.]/g, '').trim()).filter(Boolean);
  const bad = (f) => !f || f.length > 40 || BANNED_FONTS.includes(f.toLowerCase());
  if (bad(head) || bad(body)) {
    [head, body] = (suggested && suggested.fonts && suggested.fonts[0]) || one(FONT_PAIRS, rnd);
    notes.push(`fonts ${head} + ${body}`);
  }
  // the name shown in the header; never a slogan, and short
  let name = line(clean, 'name').replace(/^["“]|["”]$/g, '').trim();
  if (!name || FILLER.test(name) || name.split(/\s+/).length > 5) name = '';
  let headline = line(clean, 'headline').replace(/^["“]|["”]$/g, '');
  if (FILLER.test(headline) || headline.split(/\s+/).length > 12) headline = '';
  const sections = [];
  for (const raw of line(clean, 'sections?').toLowerCase().split(/\s*[,;/]\s*|\s+and\s+/)) {
    const k = ALIASES[raw.trim()] || raw.trim().replace(/[^a-z ]/g, '');
    if (MIDDLE.includes(k) && !sections.includes(k)) sections.push(k);
  }
  // a small model often just repeats the offered list in order: then take the parts that fit this business
  const [kind, , fit] = kindOf(`${line(clean, 'name')} ${line(clean, 'business')} ${(suggested && suggested.goal) || ''}`);
  if (sections.length >= 3 && sections.every((k, i) => k === MIDDLE[i])) sections.splice(0, sections.length, ...fit);
  // a shop shows what it sells and a café its menu: a price list instead of a services grid
  if ((kind === 'shop' || kind === 'food') && !sections.includes('prices')) {
    const at = sections.indexOf('services');
    if (at >= 0) sections[at] = 'prices'; else sections.unshift('prices');
  }
  // every site says what it offers: services, a price list (a menu for a café) or examples of work
  if (!sections.some((k) => ['services', 'prices', 'projects'].includes(k))) sections.unshift('services');
  if (sections.length < 3) for (const k of ['about', 'faq']) if (!sections.includes(k) && sections.length < 3) sections.push(k);
  return {
    business: line(clean, 'business').slice(0, 200),
    mood: line(clean, 'mood').slice(0, 60),
    colours, fonts: { head, body }, headline, name, kind,
    signature: signatureFor(line(clean, 'mood'), rnd),
    sections: sections.slice(0, 5),
    notes,
  };
}

/** The steps for a website, decided here so every step builds something visible and complete. */
function steps(brief, rnd = Math.random) {
  const out = [{ kind: 'setup', title: 'Header, colours and fonts for the whole site' }];
  for (const k of ['hero', ...brief.sections, 'contact']) {
    const menu = k === 'prices' && brief.kind === 'food';
    const shop = k === 'prices' && brief.kind === 'shop';
    out.push({ kind: k, title: menu ? 'Menu' : shop ? 'Products' : SECTIONS[k].title, variant: menu ? MENU : shop ? PRODUCTS : one(fresh(SECTIONS[k].variants), rnd) });
  }
  // half the heroes end in a slowly moving strip of what the business does (not the panel hero: it has its own frame)
  const hero = out[1];
  if (hero && !/panel in the primary colour/.test(hero.variant) && rnd() < 0.5) hero.variant += ' At the very bottom of the hero section, outside its container div, a Marquee.';
  rhythm(out.slice(1), rnd);
  return out;
}

/**
 * Which background each section sits on. A page in one colour from top to bottom looks flat, so neighbours
 * always differ and one part is a bold block in the primary colour. Which one is random per site.
 */
/** Section id → its planned background, for repairJsx. */
function tones(list) {
  const out = {};
  for (const s of list) if (s.tone) out[s.kind === 'hero' ? 'top' : s.kind] = s.tone;
  return out;
}
function rhythm(parts, rnd = Math.random) {
  const panelHero = /panel in the primary colour/.test(parts[0].variant || '');
  const boldHero = !panelHero && rnd() < 0.6;
  parts[0].tone = boldHero ? 'primary' : 'bg';
  const middle = parts.slice(1, -1);
  const bold = boldHero || !middle.length ? -1 : 1 + Math.floor(rnd() * middle.length);
  let prev = parts[0].tone;
  for (let i = 1; i < parts.length; i++) {
    const tone = i === bold ? 'primary' : prev === 'surface' ? 'bg' : 'surface';
    parts[i].tone = tone;
    prev = tone;
  }
  return parts;
}
const TONE = {
  primary: 'The <section> has bg-primary text-on-primary: a bold block. Cards inside it use bg-surface text-ink or bg-bg text-ink.',
  surface: 'The <section> has bg-surface text-ink.',
  bg: 'The <section> has bg-bg text-ink.',
};

function briefText(b) {
  return [
    b.name && `Name: ${b.name}`,
    b.business && `Business: ${b.business}`,
    b.mood && `Mood: ${b.mood}`,
    b.signature && SIGNATURES[b.signature] && `Style: ${SIGNATURES[b.signature].rule}`,
    `Colours: background ${b.colours.background}, text ${b.colours.text}, primary ${b.colours.primary}, accent ${b.colours.accent}, surface ${b.colours.surface}`,
    `Fonts: headings "${b.fonts.head}", body text "${b.fonts.body}" (already loaded from Google Fonts in index.html)`,
    b.headline && `Headline: ${b.headline}`,
  ].filter(Boolean).join('\n');
}

const pascal = (k) => k[0].toUpperCase() + k.slice(1);

// lucide icons (ISC licence, the same set v0 and Lovable use). Only names that exist in the pinned version, so
// a small model can't invent one that breaks the build.
const LUCIDE = '1.91.0';
const TAILWIND = '4.3.5';
const ICONS = 'Stethoscope HeartPulse Heart Activity Pill Syringe Baby Eye Brain Bone Smile Hospital Ambulance Microscope Thermometer Accessibility Phone Mail MapPin Clock Calendar CalendarCheck Check ShieldCheck Users User Star Sparkles Leaf House Utensils Coffee Croissant Scissors Camera Code Briefcase GraduationCap Dumbbell Car Wrench Hammer PawPrint Flower Sun Award MessageCircle ArrowRight Menu X ChevronDown Quote Globe Lock ShoppingBag Truck Gift Music BookOpen Palette Building Languages'.split(' ');
const kebab = (n) => n.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

const SERIF = /serif|garamond|caslon|playfair|lora|newsreader|literata|spectral|petrona|crimson|fraunces|gloock|young serif|zilla|baskerville|merriweather/i;
const rgb = (hex) => { let h = hex.replace('#', ''); if (h.length === 3) h = h.split('').map((c) => c + c).join(''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
const hex = (c) => `#${c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
function lum(h) {
  const [r, g, b] = rgb(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const mix = (a, b, t) => hex(rgb(a).map((v, i) => v + (rgb(b)[i] - v) * t));
/** Black or white text on a colour, whichever reads better. */
function onColour(h) {
  return lum(h) > 0.179 ? '#111111' : '#ffffff'; // where black and white have the same contrast
}

/** Small models mix colours from different palettes. Keep text readable on the background and the surface. */
function readable(c, notes = []) {
  const out = { ...c };
  if (contrast(out.text, out.background) < 4.5) { out.text = mix(onColour(out.background), out.background, 0.1); notes.push('text colour changed to stay readable'); }
  const dark = lum(out.background) < 0.179;
  if ((lum(out.surface) < 0.179) !== dark || contrast(out.text, out.surface) < 4.5) { out.surface = mix(out.background, out.text, 0.06); notes.push('surface colour matched to the background'); }
  return out;
}

/**
 * The brief as Tailwind theme values: bg-primary, text-on-primary, font-head and so on, also usable as
 * var(--color-primary). Only what the brief decided; every layout and style is the model's.
 */
function themeCss(brief) {
  const c = brief.colours;
  const sig = SIGNATURES[brief.signature];
  const dark = lum(c.background) < 0.179;
  // a light brand colour as text on the page (prices, names, links) is too faint: that text gets a deeper shade of it
  const deeper = (h) => { let x = h; for (let i = 1; i <= 10 && Math.min(contrast(x, c.background), contrast(x, c.surface)) < 4.5; i++) x = mix(h, c.text, i / 10); return x; };
  const inkFor = ['primary', 'accent'].filter((k) => Math.min(contrast(c[k], c.background), contrast(c[k], c.surface)) < 4.5);
  const stack = (f) => `'${f}', ${SERIF.test(f) ? 'Georgia, serif' : 'system-ui, sans-serif'}`;
  return `/* Colours and fonts from the design brief, as Tailwind theme values (bg-primary, font-head, …). */
@theme {
  --color-bg: ${c.background};
  --color-ink: ${c.text};
  --color-muted: color-mix(in srgb, ${c.text} 68%, ${c.background});
  --color-primary: ${c.primary};
  --color-on-primary: ${onColour(c.primary)};
  --color-accent: ${c.accent};
  --color-on-accent: ${onColour(c.accent)};
  --color-surface: ${c.surface};
  --color-line: color-mix(in srgb, ${c.text} 14%, transparent);
  --font-head: ${stack(brief.fonts.head)};
  --font-body: ${stack(brief.fonts.body)};
${sig ? `${sig.theme}\n` : ''}}

@utility container {
  width: 100%;
  max-width: 72rem;
  margin-inline: auto;
  padding-inline: 1.5rem;
}

@layer base {
  html { scroll-behavior: smooth; scroll-padding-top: 5rem; }
  body { background: var(--color-bg); color: var(--color-ink); font-family: var(--font-body); overflow-x: clip; -webkit-font-smoothing: antialiased; }
  h1, h2, h3, h4 { font-family: var(--font-head); }
  section, header, footer { isolation: isolate; }
  section { scroll-margin-top: 5rem; }
  svg { flex-shrink: 0; }
  h1, h2, h3 { text-wrap: balance; }
  h1 { letter-spacing: -0.025em; }
  p, li { text-wrap: pretty; }
  p { max-width: 68ch; }
  .text-center p, p.text-center { margin-inline: auto; }
  a, button { touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
  button, input[type="submit"] { min-height: 44px; }
  a, button, input, textarea, select { transition: color .15s, background-color .15s, border-color .15s, box-shadow .15s, transform .15s; }
  a, button, input, textarea, select { transition-timing-function: cubic-bezier(.23, 1, .32, 1); }
  input, textarea, select { width: 100%; border: 1px solid var(--color-line); border-radius: .5rem; background: var(--color-bg); color: var(--color-ink); padding: .65rem .85rem; font: inherit; font-size: 1rem; }
  textarea { min-height: 7rem; }
  input[type="checkbox"], input[type="radio"] { width: auto; }
  label { display: block; }
  :focus-visible { outline: 2px solid var(--color-accent); outline-offset: 3px; }
  ::selection { background: var(--color-primary); color: var(--color-on-primary); }
}

/* details that make it feel designed: a soft light behind the hero, the headline's key words marked, steady numbers */
#top { position: relative; }
#top::before { content: ''; position: absolute; z-index: -1; pointer-events: none; width: min(46rem, 95vw); aspect-ratio: 1; right: -14rem; top: -16rem; border-radius: 50%; background: radial-gradient(closest-side, color-mix(in srgb, var(--color-accent) 30%, transparent), transparent); }
h1 em, h2 em { font-style: inherit; padding-inline: .06em; background: linear-gradient(transparent 60%, color-mix(in srgb, var(--color-accent) 45%, transparent) 0); -webkit-box-decoration-break: clone; box-decoration-break: clone; }
.bg-primary h1 em, .bg-primary h2 em, .bg-ink h1 em { background: none; text-decoration: underline; text-decoration-color: var(--color-accent); text-decoration-thickness: .06em; text-underline-offset: .14em; }
/* the hero's picture panel: its one icon big, in the middle, in the brand colour */
#top .bg-surface:has(svg):not(:has(p, h1, h2, h3, a, button, img, ul)) { display: grid; place-items: center; min-height: 20rem; }
#top .bg-surface:has(svg):not(:has(p, h1, h2, h3, a, button, img, ul)) svg { width: clamp(7rem, 16vw, 15rem); height: auto; color: var(--color-primary); stroke-width: 1.25; }
[class*="justify-between"], table { font-variant-numeric: tabular-nums; }
@media (hover: hover) {
  a[class*="bg-primary"]:hover, button[class*="bg-primary"]:hover, a[class*="bg-accent"]:hover, button[class*="bg-accent"]:hover { transform: translateY(-1px); box-shadow: 0 12px 28px -14px color-mix(in srgb, var(--color-ink) 60%, transparent); }
  a[class*="rounded"][class*="bg-surface"]:hover, a[class*="rounded"][class*="border"]:hover { transform: translateY(-2px); }
}
a:active, button:active { transform: scale(.98); }
${dark ? 'html { color-scheme: dark; }\n' : ''}
${inkFor.map((k) => `.text-${k}, .hover\\:text-${k}:hover { color: ${deeper(c[k])}; }\n`).join('')}/* the link keyboard users get first */
.skip-link { position: absolute; left: 1rem; top: -5rem; z-index: 100; padding: .75rem 1.1rem; border-radius: .6rem; background: var(--color-ink); color: var(--color-bg); font-weight: 600; }
.skip-link:focus { top: 1rem; }

/* a photo, or the frame that waits for one: the site's colours, a camera, and what picture belongs here */
.photo { display: block; width: 100%; margin: 0; object-fit: cover; border-radius: 1.25rem; }
.photo { max-height: min(85vh, 46rem); }
/* five photos in a grid become a mosaic: the first one big, the rest around it, no tile left alone */
.grid:has(> .photo:nth-child(5):last-child):not(:has(> :not(.photo))) > .photo { grid-column: auto; grid-row: auto; }
.grid:has(> .photo:nth-child(5):last-child):not(:has(> :not(.photo))) > .photo:first-child { grid-column: span 2; }
@media (min-width: 768px) {
  .grid:has(> .photo:nth-child(5):last-child):not(:has(> :not(.photo))) { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .grid:has(> .photo:nth-child(5):last-child):not(:has(> :not(.photo))) > .photo:first-child { grid-row: span 2; }
  .grid:has(> .photo:nth-child(6):last-child):not(:has(> :not(.photo))) { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
.photo-empty { position: relative; overflow: hidden; display: grid; place-content: center; justify-items: center; gap: .85rem; padding: 1.5rem; text-align: center;
  color: color-mix(in srgb, var(--color-ink) 62%, transparent);
  background: radial-gradient(120% 90% at 15% 0%, color-mix(in srgb, var(--color-accent) 24%, transparent), transparent 62%),
    radial-gradient(100% 80% at 100% 100%, color-mix(in srgb, var(--color-primary) 22%, transparent), transparent 66%), var(--color-surface);
  box-shadow: inset 0 0 0 1px var(--color-line); }
.photo-empty::before { content: ''; position: absolute; inset: 0; pointer-events: none; opacity: .5;
  background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--color-ink) 6%, transparent) 0 1px, transparent 1px 14px); }
.photo-empty > * { position: relative; }
.photo-empty svg { width: 2.25rem; height: 2.25rem; opacity: .75; }
.photo-empty figcaption { max-width: 28ch; font-size: .9rem; line-height: 1.45; text-wrap: balance; }
.bg-primary .photo-empty, .bg-ink .photo-empty { color: color-mix(in srgb, var(--color-ink) 62%, transparent); }

/* a strip of words that moves slowly; it stops under the pointer and for people who turn motion off */
.marquee { overflow: hidden; padding-block: 1.4rem; border-block: 1px solid var(--color-line); -webkit-mask-image: linear-gradient(90deg, transparent, #000 6%, #000 94%, transparent); mask-image: linear-gradient(90deg, transparent, #000 6%, #000 94%, transparent); }
.bg-primary .marquee, .bg-ink .marquee { border-color: color-mix(in srgb, currentColor 22%, transparent); }
.marquee-track { display: flex; width: max-content; font-family: var(--font-head); font-size: clamp(1.5rem, 3vw, 2.25rem); line-height: 1.2; white-space: nowrap; animation: marquee 50s linear infinite; }
.marquee-track span { display: inline-flex; align-items: center; gap: 3rem; padding-inline-end: 3rem; }
.marquee-track span::after { content: ''; width: .4em; height: .4em; border-radius: 50%; background: var(--color-accent); }
.marquee:hover .marquee-track { animation-play-state: paused; }
@keyframes marquee { to { transform: translateX(-50%); } }

/* one sentence set large; its words light up one after another as it scrolls in */
.statement { max-width: 22ch; font-family: var(--font-head); font-size: clamp(2.1rem, 4.6vw, 3.75rem); line-height: 1.08; letter-spacing: -0.02em; text-wrap: balance; }
.text-center .statement, .statement.text-center { margin-inline: auto; }

/* a row you can swipe sideways keeps its scrollbar out of the way */
[class*="snap-x"] { scrollbar-width: none; }
[class*="snap-x"]::-webkit-scrollbar { display: none; }

${sig ? `
/* this site's style: ${brief.signature} */
${sig.css}
` : ''}
/* the first screen comes in once, calmly; not for people who turn motion off */
@media (prefers-reduced-motion: no-preference) {
  @keyframes rise { from { opacity: 0; transform: translateY(14px); } }
  #top h1 { animation: rise .7s cubic-bezier(.2, .7, .2, 1) both; }
  #top h1 ~ p, #top h1 + * { animation: rise .7s .1s cubic-bezier(.2, .7, .2, 1) both; }
  #top a, #top button { animation: rise .7s .2s cubic-bezier(.2, .7, .2, 1) both; }
}
@media (prefers-reduced-motion: reduce) { .marquee-track { animation: none; } }
@supports (animation-timeline: view()) {
  @media (prefers-reduced-motion: no-preference) {
    @keyframes word-in { from { opacity: .2; } }
    .statement { view-timeline: --statement block; }
    .statement span { animation: word-in linear both; animation-timeline: --statement; animation-range: cover calc(12% + var(--i) / var(--n) * 28%) cover calc(16% + var(--i) / var(--n) * 28%); }
  }
}
/* the other sections ease in as they scroll into view (browsers without scroll timelines just show them) */
@supports (animation-timeline: view()) {
  @media (prefers-reduced-motion: no-preference) {
    @keyframes reveal { from { opacity: 0; transform: translateY(32px); } }
    main > section:not(#top) > * { animation: reveal linear both; animation-timeline: view(); animation-range: entry 0% cover 22%; }
  }
}
`;
}

const THEME_HELP = 'Tailwind CSS is set up with the brief as theme values: bg-bg, text-ink, text-muted, bg-primary, text-on-primary, bg-accent, text-on-accent, bg-surface, border-line, font-head, font-body (in plain CSS: var(--color-primary) and so on). Use only these colours, never Tailwind\'s default ones (no gray-, slate-, blue-, indigo-, purple- or other stock colours), and no gradients between two different hues.';
const HEADER_SCALE = 'Sizes: the header is slim (py-4): business name font-head text-xl font-semibold, links text-base text-ink hover:text-primary, the button px-5 py-2.5. Only the page headline in the hero is big.';
const SCALE = 'Sizes: container max-w-6xl mx-auto px-6; the <section> element itself gets py-24 md:py-32 (once: blocks inside it use gap or mt-12, never py-24); h1 font-head text-5xl md:text-7xl leading-[1.05] tracking-tight; h2 font-head text-4xl md:text-5xl leading-tight; body text text-lg leading-relaxed; buttons rounded-full or rounded-lg (pick one for the whole site) with px-6 py-3, a hover state and a visible focus ring.';

const LANGS = { english: 'English', slovak: 'Slovak', czech: 'Czech', german: 'German', polish: 'Polish', hungarian: 'Hungarian', french: 'French', spanish: 'Spanish', italian: 'Italian', ukrainian: 'Ukrainian', russian: 'Russian', slovensky: 'Slovak', slovenčin: 'Slovak', česk: 'Czech', deutsch: 'German' };
// the link keyboard users get first, straight past the header
const SKIP = { en: 'Skip to content', sk: 'Preskočiť na obsah', cs: 'Přeskočit na obsah', de: 'Zum Inhalt springen', pl: 'Przejdź do treści', hu: 'Ugrás a tartalomhoz', fr: 'Aller au contenu', es: 'Saltar al contenido', it: 'Vai al contenuto', uk: 'Перейти до вмісту', ru: 'Перейти к содержимому' };
const LANG_CODE = { English: 'en', Slovak: 'sk', Czech: 'cs', German: 'de', Polish: 'pl', Hungarian: 'hu', French: 'fr', Spanish: 'es', Italian: 'it', Ukrainian: 'uk', Russian: 'ru' };
/** The site's language: one the user names ("in German"), else the one they wrote in. */
function language(goal) {
  const g = String(goal || '').toLowerCase();
  const named = g.match(/\b(?:in|auf|po|v|na)\s+(english|slovak|czech|german|polish|hungarian|french|spanish|italian|ukrainian|russian|deutsch|slovensky|slovenčin\w*|česk\w*)/);
  if (named) return LANGS[Object.keys(LANGS).find((k) => named[1].startsWith(k))];
  if (/[äöüß]|\b(und|für|meine?|webseite|bitte)\b/.test(g)) return 'German';
  if (/[ěřů]|\b(pro|moji|stránky)\b/.test(g)) return 'Czech';
  if (/[ľĺŕôäýžčšťďň]|\b(pre|moju|stránku|webstránku)\b/.test(g)) return 'Slovak';
  if (/[ąęłśźżćń]/.test(g)) return 'Polish';
  return 'English';
}

/**
 * Things a build doesn't catch but a visitor sees at once. They go to the same auto-repair as errors.
 * Only what can be told for sure from the code.
 */
function lint(rel, code) {
  if (!/\.(jsx|tsx|html?)$/i.test(rel)) return [];
  const out = [];
  const text = (h) => h.replace(/<[^>]+>|\{[^}]*\}/g, ' ').replace(/\s+/g, ' ').trim();
  for (const m of code.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)) {
    const h = text(m[1]);
    if (FILLER.test(h)) out.push(`${rel}: the headline "${h}" is a greeting or slogan. Replace only the headline (and the line under it if it is a slogan too) with words that say what this business does for people.`);
  }
  if (/<form\b/.test(code) && /\.jsx$|\.tsx$/i.test(rel) && !/onSubmit=/.test(code)) out.push(`${rel}: the form does nothing when sent (the page reloads and the text is lost). Add onSubmit that calls e.preventDefault() and shows a thank-you message in place of the form (useState).`);
  for (const m of code.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/g)) {
    const h = text(m[1]);
    if (/^(welcome|vitajte|willkommen|witamy|vítejte)\b/i.test(h)) out.push(`${rel}: the heading "${h}" is a greeting. Replace it with a few words that say what this section is about.`);
  }
  if (/lorem ipsum/i.test(code)) out.push(`${rel}: placeholder text (lorem ipsum). Write real text for this business.`);
  return out;
}

/** A few headline options, for when the brief's headline was a greeting or a slogan. */
function headlinePrompt(brief, goal) {
  return `Write 4 different headlines for the first screen of this website. Each says, in plain words a customer would use, what ${brief.name || 'this business'} does for people: a concrete service, place or benefit. At most 8 words each, in ${language(goal)}. Not a greeting, not a slogan, no "your … our …".
Business: ${brief.business || goal}
Write them in ${language(goal)}. Reply with the 4 headlines only, one per line.`;
}
function pickHeadline(text) {
  for (const raw of String(text || '').split('\n')) {
    const h = raw.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/^["“„']|["”“']$/g, '').trim();
    if (h && h.split(/\s+/).length <= 10 && !FILLER.test(h) && !/headline/i.test(h)) return h;
  }
  return '';
}

/** What step i asks for. vite: a React project with npm; otherwise one index.html with Tailwind from a CDN. */
function stepPrompt(goal, brief, list, i, { vite = true, year = new Date().getFullYear() } = {}) {
  const s = list[i];
  const plan = list.map((x, k) => `${k + 1}. ${x.title}${k < i ? '  (done)' : k === i ? '  <- now' : ''}`).join('\n');
  const links = [...list.filter((x) => brief.sections.includes(x.kind)).map((x) => `#${x.kind} "${x.title === 'Questions and answers' ? 'FAQ' : x.title}"`), '#contact'].join(', ');
  let what, files;
  if (s.kind === 'setup') {
    what = `The header of the site: ${brief.name ? `the name "${brief.name}"` : 'the business name (never the headline)'} in font-head with a small lucide icon that fits the business, links to the sections (${links}), and one primary button for the main action. It stays at the top when scrolling (sticky top-0 z-50, bg-bg with a border-line bottom border). One row, left to right:
1. the name with the icon
2. on wide screens the links in a row: <nav className="hidden md:flex items-center gap-6">
3. the main button: className includes "hidden md:inline-flex"
4. on phones only, a menu button: className="md:hidden", aria-label, Menu and X icons
When the menu is open, a panel under the bar shows the same links stacked (absolute top-full left-0 right-0 md:hidden bg-bg border-b border-line, each link block py-3), and tapping a link closes it. Plain <a href="#…"> links: this is one page, no router.`;
    files = vite
      ? 'Files: src/components/Header.jsx (the menu button uses useState) and src/App.jsx that renders <Header /> and an empty <main>. package.json, vite.config.js, index.html, src/main.jsx, src/index.css and src/theme.css already exist: don\'t write them.'
      : 'Files: the COMPLETE index.html with the header inside <body> before <main>, and script.js for the menu button (it also calls lucide.createIcons()). Keep everything already in <head>.';
  } else {
    const headline = s.kind !== 'hero' ? '' : `${brief.headline ? `\nUse this headline: "${brief.headline}".` : '\nWrite a specific headline about what this business does for people (at most 8 words): plain words a customer would say, not a greeting and not a slogan.'} Wrap the one or two words of it that matter most in <em> (the CSS marks them).`;
    what = `${s.variant}${headline}${s.tone ? `\n${TONE[s.tone]}` : ''}${s.kind === 'contact' ? ` The footer has ${s.tone === 'primary' ? 'bg-ink text-bg' : 'bg-primary text-on-primary'}.` : ''}`.replace('© YEAR', `© ${year}`);
    const id = s.kind === 'hero' ? 'top' : s.kind;
    files = vite
      ? `Files: src/components/${pascal(s.kind)}.jsx (a <section id="${id}">${s.kind === 'contact' ? ', plus src/components/Footer.jsx' : ''}) and the COMPLETE updated src/App.jsx that renders it after the parts already there. Keep everything that already works.`
      : `Files: the COMPLETE updated index.html with the new <section id="${id}"> added after the parts already there. Keep everything that already works, including <head>.`;
  }
  // icons that fit this business first: small models copy the example
  const ic = kindIcons(brief.kind, `${brief.business || ''} ${goal}`);
  const icons = vite
    ? `src/App.jsx only exports the page: export default function App() { … }. src/main.jsx already renders it, so never call createRoot in App.jsx. No other packages than react and lucide-react (no router).
Icons: import { ${ic[0]}, ${ic[1]} } from 'lucide-react'; then <${ic[0]} size={22} strokeWidth={1.75} aria-hidden="true" />.`
    : 'Icons: <i data-lucide="name"></i> with kebab-case names, e.g. <i data-lucide="map-pin"></i>.';
  return `We are building a website step by step: "${goal}"

Design brief (follow it exactly):
${briefText(brief)}

Steps:
${plan}

Do ONLY step ${i + 1} of ${list.length} now: ${s.title}.
${what}
${files}
${THEME_HELP}
${s.kind === 'setup' ? HEADER_SCALE : SCALE}
${kitHelp(s.variant, vite)}${icons} Only these icons exist: ${(vite ? [...ic, ...ICONS.filter((n) => !ic.includes(n))] : [...ic, ...ICONS.filter((n) => !ic.includes(n))].map(kebab)).join(', ')}. Pick ones that fit a ${brief.kind === 'other' ? 'business like this' : { food: 'bakery or café', health: 'medical practice', work: 'creative studio', trade: 'craft business', shop: 'shop' }[brief.kind] || 'business like this'}.
The main action of this site: ${KIND_ACTION[brief.kind] || KIND_ACTION.other}.
Write real, specific text for this business, all of it in ${language(goal)}, with prices in the local currency. No heading is a greeting ("Welcome to …"). Headings are in sentence case and name what the section is about. Example people get realistic first names for the country of the business (never John Doe, Jane Smith or Max Mustermann) and example prices look like real prices. No exclamation marks. Keep the boldness of this section in one place and the rest calm; leave out any decoration that doesn't help. Each section says something the others don't: About is the story and the people, not another list of services. Don't promise things the brief doesn't say (24/7 support, emergency service, free delivery). No emojis as icons. Cards only for repeated items (products, people, quotes), never a card inside a card, and no boxes, badges or cards in the hero. Form fields have their label above them and the right type and autocomplete (email, tel, name); the form handles onSubmit with e.preventDefault() and then shows a thank-you message (role="status") instead of the form; the submit button names what happens. Phone numbers are tel: links, emails mailto: links, and every button leads somewhere (the main action goes to #contact). Reply with one short sentence, then the COMPLETE content of every file, each in a code block labelled with its path.${i === list.length - 1 ? ' This is the last step: make sure the whole page works on phones too.' : ''}`;
}

/** How to use the ready-made parts this step's layout asks for (nothing for the others, to keep the prompt short). */
function kitHelp(variant, vite = true) {
  const used = KIT_PARTS.filter((n) => new RegExp(`\\b${n}s?\\b`).test(variant || ''));
  return used.length ? `${used.map((n) => KIT_HELP[n][vite ? 'vite' : 'cdn']).join('\n')}\n` : '';
}

function fontsUrl(brief) {
  const fam = (f) => f.replace(/ /g, '+');
  return `https://fonts.googleapis.com/css?family=${fam(brief.fonts.head)}:400,500,600,700|${fam(brief.fonts.body)}:400,500,600,700&subset=latin-ext&display=swap`;
}

/** The project files that are only setup, written by Glazecode so the model spends its effort on the site. */
function scaffold(brief, { title = 'Website', lang = 'en', vite = true } = {}) {
  const safeTitle = title.replace(/[<>&"]/g, '');
  const about = (brief.business || '').replace(/[<>&"]/g, '').replace(/\s+/g, ' ').trim();
  const description = about.length > 155 ? `${about.slice(0, 154).replace(/\s+\S*$/, '')}…` : about;
  const meta = description ? `
    <meta name="description" content="${description}" />
    <meta property="og:title" content="${safeTitle}" />
    <meta property="og:description" content="${description}" />` : '';
  const headLinks = `    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link rel="stylesheet" href="${fontsUrl(brief)}" />`;
  if (!vite) {
    const theme = themeCss(brief).split('\n').map((l) => (l ? `      ${l}` : l)).join('\n');
    return {
      'index.html': `<!doctype html>
<html lang="${lang}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeTitle}</title>${meta}
${headLinks}
    <script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@${TAILWIND.split('.')[0]}"></script>
    <style type="text/tailwindcss">
${theme}
    </style>
  </head>
  <body>
    <a class="skip-link" href="#top">${SKIP[lang] || SKIP.en}</a>
    <main></main>
    <script src="https://unpkg.com/lucide@${LUCIDE}/dist/umd/lucide.min.js"></script>
    <script src="script.js"></script>
  </body>
</html>
`,
      'script.js': 'lucide.createIcons();\n',
    };
  }
  const name = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'website';
  const pkg = {
    name, private: true, version: '0.1.0', type: 'module',
    scripts: { dev: 'vite', build: 'vite build', preview: 'vite preview' },
    dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1', 'lucide-react': `^${LUCIDE}` },
    devDependencies: { vite: '^5.4.0', '@vitejs/plugin-react': '^4.3.0', tailwindcss: `^${TAILWIND}`, '@tailwindcss/vite': `^${TAILWIND}` },
  };
  return {
    'package.json': `${JSON.stringify(pkg, null, 2)}\n`,
    'vite.config.js': "import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\nimport tailwindcss from '@tailwindcss/vite';\n\nexport default defineConfig({\n  plugins: [react(), tailwindcss()],\n});\n",
    'index.html': `<!doctype html>
<html lang="${lang}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="${brief.colours.background}" />
    <title>${safeTitle}</title>${meta}
${headLinks}
  </head>
  <body>
    <a class="skip-link" href="#top">${SKIP[lang] || SKIP.en}</a>
    <div id="root"></div>
    <script type="module" src="/src/main.jsx"></script>
  </body>
</html>
`,
    'src/main.jsx': "import React from 'react';\nimport ReactDOM from 'react-dom/client';\nimport App from './App.jsx';\nimport './index.css';\n\nReactDOM.createRoot(document.getElementById('root')).render(\n  <React.StrictMode>\n    <App />\n  </React.StrictMode>,\n);\n",
    'src/index.css': '@import "tailwindcss";\n@import "./theme.css";\n',
    'src/theme.css': themeCss(brief),
    'src/App.jsx': 'export default function App() {\n  return <main />;\n}\n',
    ...KIT,
  };
}

/**
 * Mistakes small models make in React files that code can repair: an icon used but never imported,
 * and a router Link on a one-page site that has no router.
 */
// index just past the closing tag of the element whose opening tag starts at `at`
function closeOf(code, at) {
  const name = (code.slice(at).match(/^<([A-Za-z][\w.]*)/) || [])[1];
  if (!name) return -1;
  const re = new RegExp(`<(/?)${name.replace('.', '\\.')}\\b(?:=>|[^>])*?(/?)>`, 'g');
  re.lastIndex = at;
  let depth = 0;
  for (let m; (m = re.exec(code));) {
    if (m[2]) { if (depth === 0) return re.lastIndex; continue; }
    depth += m[1] ? -1 : 1;
    if (depth === 0) return re.lastIndex;
  }
  return -1;
}

function plainText(s) {
  let prev;
  do { prev = s; s = s.replace(/<[^>]*>|\{[^}]*\}/g, ''); } while (s !== prev);
  return s.replace(/[<>]/g, '').trim();
}

function lintHeadings(rel, code, others) {
  const h2 = (c) => plainText((c.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/) || [])[1] || '');
  const mine = h2(code);
  if (!mine) return [];
  const h1 = Object.values(others).map((c) => plainText((c.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/) || [])[1] || '')).find(Boolean);
  if (h1 && h1.toLowerCase() === mine.toLowerCase()) return [`${rel}: its heading "${mine}" repeats the headline at the top of the page. Write a heading that says what this section is about.`];
  const same = Object.entries(others).find(([r, c]) => r.toLowerCase() !== rel.toLowerCase() && h2(c) === mine);
  return same ? [`${rel}: its heading "${mine}" is the same as in ${same[0]}. Write a heading that says what this section is about.`] : [];
}

/** Repairs a file a small model wrote. Each rule that changed something is reported to onRepair listeners by name. */
const repairListeners = [];
function onRepair(fn) { repairListeners.push(fn); }
/**
 * A button in the primary colour on a section that is itself the primary colour can't be seen: there it takes the
 * accent colour. Buttons inside a light card on that section keep theirs.
 */
function buttonsOnPrimary(code) {
  const sec = code.match(/<section\b[^>]*className="(?:[^"]*\s)?bg-primary(?:\s|")/);
  if (!sec) return code;
  const keep = [];
  let inner = code;
  for (let k, kr = /<\w+\b[^>]*className="(?:[^"]*\s)?bg-(?:surface|bg)(?:\s|")/g; (k = kr.exec(inner));) {
    const e = closeOf(inner, k.index);
    if (e > 0) { keep.push(inner.slice(k.index, e)); inner = inner.slice(0, k.index) + `\u0000${keep.length - 1}\u0000` + inner.slice(e); kr.lastIndex = k.index + 3; }
  }
  inner = inner.replace(/<(a|button)\b([^>]*?)className="([^"]*)"/g, (all, tag, mid, cls) => {
    if (!/(^|\s)bg-primary(\s|$)/.test(cls)) return all;
    const c = cls.replace(/(^|\s)bg-primary(?=\s|$)/g, '$1bg-accent').replace(/(^|\s)text-on-primary(?=\s|$)/g, '$1text-on-accent')
      .replace(/(^|\s)(hover|focus|focus-visible):(bg|ring|border)-primary\b/g, '$1$2:$3-accent');
    return `<${tag}${mid}className="${/text-on-accent/.test(c) ? c : `${c} text-on-accent`}"`;
  });
  return inner.replace(/\u0000(\d+)\u0000/g, (m, n) => keep[Number(n)]);
}

/** The ready-made parts (Photo, Marquee, Statement): imported once, as default imports, from the right folder. */
function kitImports(rel, code) {
  if (!/\.jsx$/i.test(rel) || /(Photo|Marquee|Statement)\.jsx$/i.test(rel)) return code;
  const inComponents = /(^|\/)components\//.test(rel.replace(/\\/g, '/'));
  let out = code;
  for (const n of KIT_PARTS) {
    const from = inComponents ? `./${n}.jsx` : `./components/${n}.jsx`;
    // a named import, or one from the wrong folder
    out = out.replace(new RegExp(`import\\s*\\{\\s*${n}\\s*\\}\\s*from\\s*['"][^'"]*['"];?`), `import ${n} from '${from}';`)
      .replace(new RegExp(`(import\\s+${n}\\s+from\\s*)['"][^'"]*['"]`), `$1'${from}'`);
    if (new RegExp(`<${n}\\b`).test(out) && !new RegExp(`import\\s+${n}\\b`).test(out)) {
      const imports = [...out.matchAll(/^import .*$/gm)];
      const at = imports.length ? imports[imports.length - 1].index + imports[imports.length - 1][0].length + 1 : 0;
      out = `${out.slice(0, at)}import ${n} from '${from}';\n${out.slice(at)}`;
    }
  }
  return out;
}

/**
 * App.jsx renders every part already built, in the order of the plan. Small models rewriting App.jsx sometimes
 * drop one (the menu disappears from the page although its file is there).
 */
function keepParts(code, kinds, exists = () => true) {
  const names = [];
  for (const k of kinds) {
    if (k === 'setup') names.push('Header');
    else names.push(pascal(k));
    if (k === 'contact') names.push('Footer');
  }
  let out = code;
  const style = (out.match(/from\s*['"]\.\/components\/\w+(\.jsx)?['"]/) || [])[1] || '';
  names.forEach((n, i) => {
    if (new RegExp(`<${n}\\b`).test(out) || !exists(`src/components/${n}.jsx`)) return;
    if (!new RegExp(`import\\s+${n}\\b`).test(out)) {
      const imports = [...out.matchAll(/^import .*$/gm)];
      const at = imports.length ? imports[imports.length - 1].index + imports[imports.length - 1][0].length + 1 : 0;
      out = `${out.slice(0, at)}import ${n} from './components/${n}${style}';\n${out.slice(at)}`;
    }
    // after the closest earlier part on the page, else before the closest later one, else at the end of <main>
    const before = names.slice(0, i).reverse().find((m) => new RegExp(`<${m}\\b[^>]*/>`).test(out));
    const after = names.slice(i + 1).find((m) => new RegExp(`<${m}\\b[^>]*/>`).test(out));
    if (n === 'Footer' && /<\/main>/.test(out)) out = out.replace(/([ \t]*)<\/main>/, (m, ind) => `${m}\n${ind}<Footer />`);
    else if (before && n !== 'Footer') out = out.replace(new RegExp(`([ \\t]*)(<${before}\\b[^>]*/>)`), (m, ind, tag) => `${ind}${tag}\n${ind}<${n} />`);
    else if (after) out = out.replace(new RegExp(`([ \\t]*)(<${after}\\b[^>]*/>)`), (m, ind, tag) => `${ind}<${n} />\n${ind}${tag}`);
    else if (/<\/main>/.test(out)) out = out.replace(/([ \t]*)<\/main>/, (m, ind) => `${ind}  <${n} />\n${m}`);
  });
  return out;
}

/** The headline's last words in <em> when the model left it plain text: the CSS marks them. */
function markHeadline(code) {
  if (/<em\b/.test(code)) return code;
  return code.replace(/(<h1\b[^>]*>)(\s*)([^<>{}]+?)(\s*)(<\/h1>)/, (all, open, a, text, b, close) => {
    const words = text.trim().split(/\s+/);
    if (words.length < 3) return all;
    return `${open}${a}${words.slice(0, -2).join(' ')} <em>${words.slice(-2).join(' ')}</em>${b}${close}`;
  });
}

function repairJsx(rel, code, exists = null, tones = null) {
  const hits = [];
  let last = code;
  let name = 'section-background';
  const cp = (next, value) => { if (value !== last) hits.push(name); last = value; name = next; };
  const out = repairRules(rel, code, exists, tones, cp);
  cp('', out);
  if (hits.length) for (const fn of repairListeners) { try { fn(hits); } catch { /* a listener never breaks a repair */ } }
  return out;
}
function repairRules(rel, code, exists, tones, cp) {
  if (!/\.[jt]sx$/i.test(rel)) return code;
  let out = code;
  if (tones) out = out.replace(/<section\b[^>]*>/g, (tag) => {
    const id = (tag.match(/\bid="([^"]+)"/) || [])[1];
    const tone = id && (tones[id] || (id === 'hero' && tones.top));
    const cls = (tag.match(/className="([^"]*)"/) || [])[1];
    if (!tone || cls == null || new RegExp(`(^|\\s)bg-${tone}(\\s|$)`).test(cls)) return tag;
    const rest = cls.replace(/(^|\s)(bg-(bg|surface|primary|accent|ink)|text-(ink|bg|on-primary|on-accent))(?=\s|$)/g, '').replace(/\s+/g, ' ').trim();
    return tag.replace(cls, `${tone === 'primary' ? 'bg-primary text-on-primary' : `bg-${tone} text-ink`} ${rest}`.trim());
  });
  cp('section-import', out);
  // a section imported before the step that writes it: leave it out until it exists
  if (exists) {
    const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')).split('/') : [];
    const target = (spec) => spec.split('/').reduce((p, part) => (part === '.' ? p : part === '..' ? p.slice(0, -1) : [...p, part]), dir).join('/');
    const found = (base) => (/\.\w+$/.test(base) ? exists(base) : ['.jsx', '.tsx', '.js', '/index.jsx', '/index.js'].some((e) => exists(base + e)));
    const gone = [];
    out = out.replace(/^import\s+(\w+)\s+from\s+['"](\.{1,2}\/[^'"]+)['"];?[ \t]*\r?\n/gm, (line, name, spec) => {
      if (!/(^|\/)components\//.test(spec) || found(target(spec))) return line;
      gone.push(name);
      return '';
    });
    for (const name of gone) out = out.replace(new RegExp(`^[ \\t]*<${name}\\b[^>]*/>[ \\t]*\\r?\\n`, 'gm'), '').replace(new RegExp(`<${name}\\b[^>]*/>`, 'g'), '');
  }
  cp('router-links', out);
  if (/from ['"]react-router(-dom)?['"]/.test(out) && !/<(BrowserRouter|Routes|Route)\b/.test(out)) {
    out = out.replace(/^import [^;\n]*from ['"]react-router(-dom)?['"];?[ \t]*\r?\n/m, '')
      .replace(/<Link(\s[^>]*?)\bto=/g, '<a$1href=').replace(/<\/Link>/g, '</a>');
  }
  cp('stock-colours', out);
  // Tailwind's stock colours instead of the brief's: greys become text, muted text, surface and lines; any hue the primary
  out = out.replace(/className=(["'`])([^"'`]*)\1/g, (all, q, cls) => {
    const c = cls.replace(/(^|\s)((?:[\w-]+:)*)(text|bg|border|ring|divide|from|via|to)-(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(\d{2,3})(\/\d+)?(?=\s|$)/g, (m, sp, pre, kind, hue, n, alpha) => {
      const grey = /slate|gray|zinc|neutral|stone/.test(hue);
      let to;
      if (kind === 'border' || kind === 'divide') to = grey ? 'line' : 'primary';
      else if (kind === 'text') to = grey ? (Number(n) >= 600 ? 'ink' : 'muted') : 'primary';
      else if (kind === 'bg') to = grey ? (Number(n) <= 300 ? 'surface' : Number(n) >= 800 ? 'ink' : 'muted') : 'primary';
      else to = grey ? 'surface' : 'primary';
      return `${sp}${pre}${kind}-${to}${alpha || ''}`;
    });
    return c === cls ? all : `className=${q}${c}${q}`;
  });
  cp('own-background-text', out);
  // the text colour that belongs to an element's own background (and classes that don't exist, like text-on-surface)
  out = out.replace(/className=(["'`])([^"'`]*)\1/g, (all, q, cls) => {
    // a white card is the brief's card colour, so it suits dark designs too
    let c = cls.replace(/(^|\s)bg-white(?=\s|$)/, '$1bg-surface').replace(/(^|\s)text-on-(surface|bg|ink|muted)\b/g, '$1text-ink');
    const bg = (c.match(/(?:^|\s)bg-(primary|accent|surface|bg)(?=\s|$)/) || [])[1];
    if (bg) {
      // its own text colour too: otherwise it inherits the parent's, e.g. white text from a dark hero
      const right = bg === 'primary' ? 'text-on-primary' : bg === 'accent' ? 'text-on-accent' : 'text-ink';
      const own = /(^|\s)text-(white|black|ink|on-primary|on-accent|primary|accent|bg|surface)(?=\s|$)/;
      c = own.test(c) ? c.replace(own, `$1${right}`) : `${c} ${right}`;
    }
    // a centred column centres its text as well
    if (/(^|\s)flex-col(\s|$)/.test(c) && /(^|\s)items-center(\s|$)/.test(c) && !/(^|\s)text-(left|center|right)(\s|$)/.test(c)) c += ' text-center';
    return c === cls ? all : `className=${q}${c}${q}`;
  });
  cp('on-colour-text', out);
  // text-on-primary is only readable on bg-primary (same for accent): elsewhere it is the normal text colour
  out = out.replace(/className=(["'`])([^"'`]*)\1/g, (all, q, cls) => {
    let c = cls;
    for (const k of ['primary', 'accent']) if (!new RegExp(`(^|[\\s"'\`])bg-${k}(?=[\\s"'\`])`).test(code) && new RegExp(`(^|\\s)(hover:)?text-on-${k}\\b`).test(c) && !new RegExp(`(^|\\s)bg-${k}\\b`).test(c)) c = c.replace(new RegExp(`(^|\\s)text-on-${k}(/\\d+)?\\b`, 'g'), '$1text-ink').replace(new RegExp(`(^|\\s)hover:text-on-${k}(/\\d+)?\\b`, 'g'), `$1hover:text-${k}`);
    // a full-size decoration layer goes behind the content, never on top of the text
    if (/(^|\s)absolute(\s|$)/.test(c) && /(^|\s)inset-0(\s|$)/.test(c) && !/(^|\s)-?z-/.test(c)) c += ' -z-10 pointer-events-none';
    return c === cls ? all : `className=${q}${c}${q}`;
  });
  cp('section-spacing', out);
  // section spacing belongs on the <section>, once; inside it, the same padding repeated leaves big empty bands
  const big = /(^|\s)(?:md:|lg:)?py-(2[0-9]|3[0-9]|4[0-9])(?=\s|$)/g;
  const sections = [...out.matchAll(/<section\b[^>]*>/g)];
  if (sections.length === 1) {
    let inner = 0;
    out = out.replace(/<(\w+)(\s[^>]*?)className=(["'`])([^"'`]*)\3/g, (all, tag, mid, q, cls) => {
      if (tag === 'section') return all;
      if (!big.test(cls)) return all;
      big.lastIndex = 0;
      inner++;
      const c = `${cls.replace(big, '').replace(/\s+/g, ' ').trim()}${inner > 1 && !/(^|\s)mt-/.test(cls) ? ' mt-16' : ''}`;
      return `<${tag}${mid}className=${q}${c}${q}`;
    });
    if (inner) out = out.replace(/<section\b([^>]*?)className=(["'`])([^"'`]*)\2/, (all, mid, q, cls) => (big.test(cls) ? all : `<section${mid}className=${q}${cls} py-24 md:py-32${q}`));
    big.lastIndex = 0;
  }
  cp('phone-links', out);
  // phone numbers and emails in the text become links you can tap; links to nowhere go to the contact section
  out = out.replace(/(<a\b[^>]*>[\s\S]*?<\/a>)|>([^<>{}]*)(?=<)/g, (all, link, text) => {
    if (link || !text || !text.trim()) return all;
    const t = text
      .replace(/(\+\d{1,3}(?:[ \u00a0-]?\d{2,4}){2,4})/g, (n) => `<a href="tel:${n.replace(/[^\d+]/g, '')}" className="underline underline-offset-4">${n}</a>`)
      .replace(/\b([\w.+-]+@[\w-]+\.[\w.]{2,})\b/g, '<a href="mailto:$1" className="underline underline-offset-4">$1</a>');
    return `>${t}`;
  });
  out = out.replace(/href=(["'])#\1/g, 'href="#contact"');
  cp('header-menu', out);
  // the phone menu closes when a link in it is tapped (else it stays open over the page)
  const toggle = /Header\.[jt]sx$/.test(rel) && out.match(/const\s*\[\s*(\w+)\s*,\s*(set\w+)\s*\]\s*=\s*useState\(\s*false\s*\)/);
  if (toggle) toggle.splice(1, 2, toggle[2], toggle[1]);
  if (toggle) {
    out = out.replace(/<a\b(?![^>]*onClick)([^>]*\bhref=["']#[^"']*["'][^>]*)>/g, `<a$1 onClick={() => ${toggle[1]}(false)}>`);
    // the menu button is for phones: shown below md, hidden from md up (models often swap this)
    out = out.replace(/<button\b(?:=>|[^>])*>/g, (tag) => {
      if (!tag.includes(`${toggle[1]}(`)) return tag;
      const t = tag.replace(/\bhidden md:(inline-flex|flex|block|inline-block)\b/, 'md:hidden');
      return /\bmd:hidden\b/.test(t) ? t : t.replace(/className="/, 'className="md:hidden ');
    });
    // no row of links for wide screens: the menu panel becomes that row from md up
    if (!/\bhidden md:flex\b/.test(out)) {
      out = out.replace(new RegExp(`className=\\{\`([^\`]*)\\$\\{\\s*${toggle[2]}\\s*\\?`), (m, pre) => m.replace(pre, `${pre.trimEnd()} md:static md:flex md:items-center md:gap-2 md:border-0 md:bg-transparent `));
    }
  }
  cp('section-width', out);
  if ((out.match(/<section\b/g) || []).length === 1) {
    const open = out.match(/<section\b[^>]*className="([^"]*)"[^>]*>/);
    if (open && (/(^|\s)container(\s|$)/.test(open[1]) || (/(^|\s)max-w-\S+/.test(open[1]) && /(^|\s)mx-auto(\s|$)/.test(open[1]))) && /(^|\s)bg-/.test(open[1])) {
      const cls = open[1].split(/\s+/);
      const inner = cls.filter((c) => /^(container|max-w-\S+|mx-auto|px-\S+|md:px-\S+|lg:px-\S+|flex|grid|flex-col|md:flex-row|lg:flex-row|items-\S+|justify-\S+|gap-\S+|md:gap-\S+|text-center|grid-cols-\S+|md:grid-cols-\S+|lg:grid-cols-\S+)$/.test(c));
      const outer = cls.filter((c) => !inner.includes(c));
      const tag = open[0].replace(open[1], outer.join(' '));
      const end = out.lastIndexOf('</section>');
      out = out.slice(0, open.index) + tag + `<div className="${inner.join(' ')}">` + out.slice(open.index + open[0].length, end) + '</div>' + out.slice(end);
    }
  }
  cp('quote-size', out);
  // quotes set like headlines take a whole screen each
  out = out.replace(/<blockquote\b[^>]*className="([^"]*)"/g, (tag, cls) => (/(^|\s)(md:|lg:)?text-([3-9]xl)\b/.test(cls)
    ? tag.replace(cls, `${cls.replace(/(^|\s)(md:|lg:)?text-([2-9]xl)\b/g, '').replace(/\s+/g, ' ').trim()} text-xl md:text-2xl`)
    : tag));
  cp('one-h1', out);
  // the page has one h1, the headline in the hero; the brand in the header links to the top instead
  if (/Header\.[jt]sx$/.test(rel)) out = out.replace(/<h1\b([^>]*)>([\s\S]*?)<\/h1>/g, (m, attrs, inner) => `<a href="#top"${attrs}>${inner}</a>`);
  cp('button-on-own-colour', out);
  out = buttonsOnPrimary(out);
  cp('menu-leaders', out);
  // a dotted line between a name and its price fills the space; models often stretch the name instead
  if (/border-dotted/.test(out)) {
    out = out.replace(/<span\b([^>]*)className="([^"]*)"/g, (all, mid, cls) => {
      const dotted = /(^|\s)border-dotted(\s|$)/.test(cls);
      const c = dotted ? (/(^|\s)flex-1(\s|$)/.test(cls) ? cls : `flex-1 ${cls}`) : cls.replace(/(^|\s)flex-1(?=\s|$)/g, '').replace(/\s+/g, ' ').trim();
      if (c === cls) return all;
      return c ? `<span${mid}className="${c}"` : `<span${mid.replace(/\s+$/, '')}`;
    }).replace(/className="([^"]*)\bjustify-between\b([^"]*)"(?=[^>]*>\s*<span\b[^>]*>[^<]*<\/span>\s*<span\b[^>]*border-dotted)/g, (all, a, b) => all.replace(/\bitems-center\b/, 'items-baseline'));
  }
  cp('fake-images', out);
  // a picture from a file or site that isn't there becomes the photo frame (a real file in public/ stays)
  out = out.replace(/<img\b((?:=>|[^>])*?)\/?>/g, (tag, attrs) => {
    const get = (n) => (attrs.match(new RegExp(`\\b${n}=(?:"([^"]*)"|'([^']*)')`)) || []).slice(1).find((v) => v !== undefined);
    const src = get('src');
    if (src === undefined || /\{/.test(attrs.replace(/className=\{[^}]*\}/, '')) || (src.startsWith('/') && !/placeholder|example/i.test(src))) return tag;
    const label = (get('alt') || '').replace(/"/g, '');
    const cls = get('className');
    return `<Photo label="${label}"${cls ? ` className="${cls}"` : ''} />`;
  });
  cp('kit-imports', out);
  out = kitImports(rel, out);
  cp('typography', out);
  // "..." as one character, and a dash between two times or numbers as a range
  out = out.replace(/>([^<>{}()[\]=;]+)</g, (m, t) => `>${t.replace(/(\S)\.\.\.(?=\s|$)/g, '$1…').replace(/(\d)\s+-\s+(\d)/g, '$1 – $2')}<`);
  cp('headline-mark', out);
  if (!/Header\.[jt]sx$/.test(rel)) out = markHeadline(out);
  cp('small-text', out);
  // nothing smaller than 14px
  out = out.replace(/className=("[^"]*"|'[^']*'|\{`[^`]*`\})/g, (m) => m.replace(/(^|[\s"'`:])text-xs\b/g, '$1text-sm'));
  cp('form-fields', out);
  // form fields: the right keyboard on phones and autofill (type and autocomplete)
  out = out.replace(/<input\b(?:=>|[^>])*>/g, (tag) => {
    const attr = (n) => (tag.match(new RegExp(`\\b${n}=["']([^"']*)["']`)) || [])[1] || '';
    const type = attr('type').toLowerCase();
    if (type && !['text', 'email', 'tel'].includes(type)) return tag;
    const hint = `${attr('name')} ${attr('id')} ${attr('placeholder')}`.toLowerCase();
    const mail = type === 'email' || /e-?mail/.test(hint);
    const phone = type === 'tel' || /phone|tel\b|telefon|mobil/.test(hint);
    const kind = mail && !phone ? 'email' : phone && !mail ? 'tel' : !type || type === 'text' ? (/^(full[-_ ]?)?name$/.test(attr('name') || attr('id')) ? 'name' : '') : '';
    if (!kind) return tag;
    let t = tag;
    if (kind !== 'name' && !type) t = t.replace(/^<input\b/, `<input type="${kind}"`);
    if (!/\bautoComplete=/.test(t)) t = t.replace(/^<input\b/, `<input autoComplete="${kind}"`);
    return t;
  });
  cp('arrows', out);
  // "→" after button and link text
  out = out.replace(/\s*(→|->)\s*(?=<\/(a|button)>)/g, '');
  cp('block-text-colour', out);
  // dark text inside a block that has its own dark or coloured background (often the footer)
  const ON = { primary: 'on-primary', ink: 'bg', accent: 'on-accent' };
  for (const [bg, on] of Object.entries(ON)) {
    const re = new RegExp(`<(\\w+)\\b[^>]*className="(?:[^"]*\\s)?bg-${bg}(?:\\s|")`, 'g');
    for (let m; (m = re.exec(out));) {
      const end = closeOf(out, m.index);
      if (end < 0) continue;
      let inner = out.slice(m.index, end);
      // leave light cards inside it alone
      const keep = [];
      for (let k, kr = /<\w+\b[^>]*className="(?:[^"]*\s)?bg-(?:surface|bg)(?:\s|")/g; (k = kr.exec(inner));) {
        const e = closeOf(inner, k.index);
        if (e > 0) { keep.push(inner.slice(k.index, e)); inner = inner.slice(0, k.index) + `\u0000${keep.length - 1}\u0000` + inner.slice(e); kr.lastIndex = k.index + 3; }
      }
      inner = inner.replace(/className="([^"]*)"/g, (c, cls) => `className="${(/(^|\s)bg-/.test(cls) ? cls : cls.replace(new RegExp(`(^|\\s)text-${bg}(?=\\s|$)`, 'g'), `$1text-${on}`))
        .replace(/(^|\s)text-(ink|muted)(?=\s|$)/g, `$1text-${on}`)
        .replace(/(^|\s)hover:text-(primary|ink|on-primary|bg|on-accent)(?=\s|$)/g, (h, sp) => `${sp}hover:text-${bg === 'accent' ? on : 'accent'}`)}"`);
      inner = inner.replace(/\u0000(\d+)\u0000/g, (x, n) => keep[n]);
      out = out.slice(0, m.index) + inner + out.slice(end);
      re.lastIndex = m.index + 1;
    }
  }
  cp('menu-copy', out);
  // a copy of the header's phone menu inside another section (models copy the file they just saw)
  const menuCopy = !/Header\.[jt]sx$/.test(rel) && /\bMenu\b[^;]*from 'lucide-react'/.test(out) && out.match(/const\s*\[\s*(\w+)\s*,\s*(set\w+)\s*\]\s*=\s*useState\(\s*false\s*\)/);
  if (menuCopy) {
    const [, v, set] = menuCopy;
    for (let b, br = /<button\b(?:=>|[^>])*>/g; (b = br.exec(out));) {
      if (!b[0].includes(`${set}(!${v})`)) continue;
      const e = closeOf(out, b.index);
      if (e > 0) { out = out.slice(0, b.index) + out.slice(e); br.lastIndex = b.index; }
    }
    const open = out.search(new RegExp(`\\{\\s*${v}\\s*&&\\s*\\(`));
    if (open >= 0) {
      let depth = 0, i = open;
      for (; i < out.length; i++) { if (out[i] === '{') depth++; else if (out[i] === '}' && --depth === 0) break; }
      if (/href="#/.test(out.slice(open, i))) out = out.slice(0, open) + out.slice(i + 1);
    }
  }
  cp('thank-you-message', out);
  // a thank-you message that is there before anyone sends the form
  const status = out.match(/<(p|div)\b[^>]*role="status"[^>]*>[\s\S]*?<\/\1>/);
  if (status && /<form\b/.test(out) && !/(&&|\?)\s*\(?\s*$/.test(out.slice(0, status.index))) {
    const flag = /\bsent\b/.test(out) ? 'done' : 'sent';
    const set = `set${flag[0].toUpperCase()}${flag.slice(1)}`;
    out = out.slice(0, status.index) + `{${flag} && ${status[0]}}` + out.slice(status.index + status[0].length);
    if (/alert\([^)]*\);?/.test(out)) out = out.replace(/alert\([^)]*\);?/, `${set}(true);`);
    else out = out.replace(/(onSubmit=\{[^]*?\.preventDefault\(\);?)/, `$1 ${set}(true);`);
    out = out.replace(/((?:function\s+[A-Z]\w*\s*\([^)]*\)|const\s+[A-Z]\w*\s*=\s*\([^)]*\)\s*=>)\s*\{)/, `$1\n  const [${flag}, ${set}] = useState(false);`);
    if (!/\buseState\b[^;\n]*from ['"]react['"]/.test(out)) {
      if (/import\s*\{([^}]*)\}\s*from\s*['"]react['"]/.test(out)) out = out.replace(/import\s*\{([^}]*)\}\s*from\s*['"]react['"]/, (a, n) => `import { ${n.trim()}, useState } from 'react'`);
      else if (/import\s+React\s+from\s+['"]react['"]/.test(out)) out = out.replace(/import\s+React\s+from\s+['"]react['"]/, "import React, { useState } from 'react'");
      else out = `import { useState } from 'react';\n${out}`;
    }
  }
  cp('footer-stack', out);
  // a name and a line of text side by side with no space between them (often the footer)
  out = out.replace(/<div className="([^"]*)">(\s*<h([1-6])\b[^>]*>[\s\S]*?<\/h\3>\s*<p\b)/g, (all, cls, rest) => (/(^|\s)flex(\s|$)/.test(cls) && !/flex-col|gap-|space-x-/.test(cls) ? `<div className="${cls.replace(/(^|\s)flex(?=\s|$)/, '$1flex flex-col')}">${rest}` : all));
  cp('faq-chevron', out);
  // a tick as the open/close sign of a question
  if (/<(summary|button)\b[^>]*>(?:(?!<\/(?:summary|button)>)[\s\S])*?<Check\b/.test(out) && /<details\b|aria-expanded|id="faq"/.test(out)) out = out.replace(/<Check\b/g, '<ChevronDown');
  cp('unused-icons', out);
  // icons imported but never used
  out = out.replace(/import\s*\{([^}]*)\}\s*from\s*['"]lucide-react['"];?[ \t]*(\r?\n)?/, (line, names, nl) => {
    const rest = out.replace(line, '');
    const used = names.split(',').map((n) => n.trim()).filter((n) => n && ((k) => new RegExp(`<${k}\\b|[{(\\[,:=?]\\s*${k}\\b`).test(rest))(n.split(/\s+as\s+/).pop()));
    return used.length ? `import { ${used.join(', ')} } from 'lucide-react';${nl || ''}` : '';
  });
  cp('missing-icons', out);
  const known = new Set(ICONS);
  const declared = new Set();
  for (const m of out.matchAll(/import\s+(?:(\w+)\s*,?\s*)?(?:\{([^}]*)\})?\s*from/g)) {
    if (m[1]) declared.add(m[1]);
    for (const n of (m[2] || '').split(',')) { const k = n.trim().split(/\s+as\s+/).pop(); if (k) declared.add(k); }
  }
  for (const m of out.matchAll(/\b(?:function|const|let|class)\s+([A-Z]\w*)/g)) declared.add(m[1]);
  const missing = [...new Set([...out.matchAll(/<([A-Z][A-Za-z0-9]*)\b/g)].map((m) => m[1]))].filter((n) => known.has(n) && !declared.has(n));
  if (!missing.length) return out;
  const lucide = /import\s*\{([^}]*)\}\s*from\s*['"]lucide-react['"];?/;
  if (lucide.test(out)) return out.replace(lucide, (all, names) => `import { ${[...names.split(',').map((n) => n.trim()).filter(Boolean), ...missing].join(', ')} } from 'lucide-react';`);
  const imports = [...out.matchAll(/^import .*$/gm)];
  const at = imports.length ? imports[imports.length - 1].index + imports[imports.length - 1][0].length + 1 : 0;
  return `${out.slice(0, at)}import { ${missing.join(', ')} } from 'lucide-react';\n${out.slice(at)}`;
}

// "Made with Glazecode" as the last line of the footer, unless the user turned it off in the settings
const CREDIT_URL = 'https://alexoftheforest.github.io/glazecode/';
function credit(rel, code) {
  const jsx = /\.[jt]sx$/i.test(rel);
  if (!jsx && !/\.html?$/i.test(rel)) return code;
  let end = code.lastIndexOf('</footer>');
  const start = code.lastIndexOf('<footer', end);
  if (end < 0 || start < 0 || code.includes(CREDIT_URL)) return code;
  // most footers wrap everything in one container div: the line goes in there, so it gets the same padding
  const inner = footerWrapperEnd(code, code.indexOf('>', start) + 1, end);
  if (inner > 0) end = inner;
  const indent = (code.slice(code.lastIndexOf('\n', end) + 1, end).match(/^[ \t]*/) || [''])[0];
  const cls = jsx ? 'className' : 'class';
  const center = /\btext-center\b/.test(code.slice(start, end)) ? ' text-center' : '';
  const line = `${indent}  <p ${cls}="mt-6 text-sm opacity-70${center}">Made with <a href="${CREDIT_URL}" ${cls}="underline">Glazecode</a></p>\n`;
  const at = code.lastIndexOf('\n', end) + 1;
  if (at <= start) return code;
  return code.slice(0, at) + line + code.slice(at);
}

// Where the footer's single wrapping div closes, or -1 when its children sit in the footer directly
function footerWrapperEnd(code, from, to) {
  const body = code.slice(from, to);
  const first = body.search(/\S/);
  if (first < 0 || !body.startsWith('<div', first) || !/^\s*<\/div>\s*$/.test(body.slice(body.lastIndexOf('</div>')))) return -1;
  const tags = /<div\b[^>]*?(\/?)>|<\/div>/g;
  let depth = 0, m;
  while ((m = tags.exec(body))) {
    if (m[0] === '</div>') depth--;
    else if (!m[1]) depth++;
    if (depth === 0) return m.index === body.lastIndexOf('</div>') ? from + m.index : -1;
  }
  return -1;
}

/** Files a website step needs in full; the others are only listed, so small models keep room to answer. */
function stepFiles(list, i, vite = true) {
  if (!vite) return ['index.html', 'script.js'];
  const part = (k) => `src/components/${pascal(k === 'setup' ? 'header' : k)}.jsx`;
  // the part before (to match its style) and this step's own part (when an error in it is being repaired)
  const own = [part(list[i].kind), ...(list[i].kind === 'contact' ? ['src/components/Footer.jsx'] : [])];
  return ['src/theme.css', 'src/App.jsx', ...(i > 0 ? [part(list[i - 1].kind)] : []), ...own];
}

module.exports = { refused, keepParts, KIT, kitHelp, kitImports, useHistory, historyOf, SIGNATURES, signatureFor, markHeadline, buttonsOnPrimary, credit, onRepair, tones, lintHeadings, closeOf, headlinePrompt, pickHeadline, LANG_CODE, lint, language, readable, contrast, briefPrompt, parseBrief, steps, stepPrompt, scaffold, stepFiles, repairJsx, themeCss, onColour, ICONS, LUCIDE, TAILWIND, briefText, PALETTES, FONT_PAIRS, MOODS, SECTIONS, BANNED_FONTS };
