# The languages

Each has a file of terms here and its texts in `web/src/lib/i18n/locales/`. All were
written by an AI model from the English, checked against their terms, and in part
translated back to look for changes of meaning by the same model. **None has been
read by a native speaker yet.** The menu marks those with an asterisk.

| Language | Native review | Confidence | What to doubt first |
|---|---|---|---|
| [Spanish](es.md) (Latin America) | none yet | good | *puente* for a jumper, *en alto* and *en bajo* for levels |
| [Portuguese](pt-BR.md) (Brazil) | none yet | good | *nó* for a net, *trepidação* for bounce, *porta* for a gate and for a port |
| [French](fr.md) | none yet | good | *strap* for a jumper, the short labels of the scope |
| [German](de.md) | none yet | medium | messages about holes and jumpers, *Drahtbrücke*, long labels |
| [Japanese](ja.md) | none yet | good for sentences, medium for short labels | アーム, 立上り, the labels of the scope |
| [Hindi](hi.md) | none yet | medium | long descriptions; how much English to keep in Devanagari |
| [Arabic](ar.md) | none yet | medium | القدح for trigger, ماسك for latch, دائرة or دارة for circuit |

## Correcting one

Change the right-hand side in the language's file, and open a pull request. To
change a term, change it in its file here and everywhere it is used. `npm run i18n`
in `web/` says whether a value or a plural was lost.

## Adding one

1. Write its terms here first, from textbooks and datasheets in the language.
2. `npm run i18n -- --todo xx` in `web/` gives every text, with where it is used.
   Write `locales/xx.json` from it.
3. Add the language to `LANGUAGES` in `web/src/lib/i18n/languages.ts`, with
   `rtl: true` if it is written from right to left.
4. Look at it, at the width of a phone too.

One that cannot be done well is better left out: English is read by more people
than a wrong technical term.
