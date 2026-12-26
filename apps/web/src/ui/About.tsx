/** Who is behind this, and where its source code is, as its licence asks for. */
const LINKS = [
  { href: 'https://github.com/alpaca-tools/alpaca-slicer', label: 'Source code' },
  { href: 'https://alpacatools.org/impressum.html', label: 'Impressum', lang: 'de' },
  { href: 'https://alpacatools.org/datenschutz.html', label: 'Privacy', lang: 'de' },
];

export function About() {
  return (
    <nav className="about-links" aria-label="About Alpaca Slicer">
      {LINKS.map(({ href, label, lang }) => (
        <a key={href} href={href} hrefLang={lang} target="_blank" rel="noopener">
          {label}
        </a>
      ))}
    </nav>
  );
}
