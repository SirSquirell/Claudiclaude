# Wat er nieuw is — 0.75.0

**Geen resync nodig, maar bedragen kunnen bij het openen veranderen.** Vijf fouten in de
berekening en de synchronisatie zijn gerepareerd. Alles wordt opnieuw uitgerekend uit wat er al
staat. De volledige geschiedenis staat in [CHANGELOG.md](CHANGELOG.md).

> **Hoef je te resyncen voor deze versie? Nee, op één uitzondering na:** staat je reconciliatie op
> rood en mis je transacties uit een bepaalde maand, gebruik dan één keer *Wissen & opnieuw
> ophalen*.

---

## Een aandelensplitsing kon je historie vertekenen

Had je na een splitsing vaker gehandeld dan ervoor, dan werden je aandelen van vóór de splitsing
tegen de prijs van erna gewaardeerd. Je zag dan een positie die te klein was en op de dag van de
splitsing een winst die er niet was. De waarde van vandaag klopte wel, dus de controle bleef groen.
Dat is opgelost; je ziet het terug als een melding *Koersen herschaald*.

## Dividend in dollars telde als euro's

Een dividend dat DEGIRO in een andere valuta boekt, werd in de inkomenscijfers als hetzelfde
aantal euro's meegeteld. Het wordt nu omgerekend met de koers van die dag. De waarde van je
portefeuille en je resultaat waren altijd goed; het gaat om de pagina *Dividend*, het rendement per
positie en de bronbelasting.

## De controle laat geen cent meer door

De vergelijking met het totaal van DEGIRO keurde in sommige gevallen een verschil van precies één
cent goed. Dat doet hij niet meer.

## Onbekende regels worden niet meer geraden

Een kasregel met een omschrijving die Asteria niet kent, werd soms als storting of als transactie
geteld zonder dat je dat zag. Die staan nu bij de onherkende regels onder *Meldingen*. Het aantal
daar kan dus hoger zijn dan je gewend was.

## Een maand die DEGIRO weigerde, komt alsnog

Gaf DEGIRO tijdens het ophalen voor één maand een fout, dan werd die maand daarna nooit meer
gevraagd. Asteria onthoudt die maanden nu en vraagt ze bij elke synchronisatie opnieuw, tot ze
binnen zijn.
