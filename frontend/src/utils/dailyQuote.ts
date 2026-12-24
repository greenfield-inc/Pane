/** Each was read in the source linked beside it; a few start mid-sentence there. Add one only the same way. */
export const QUOTES: ReadonlyArray<{ text: string; who: string }> = [
  // Epigrams on Programming, no. 40, 1982: https://www.cs.yale.edu/homes/perlis-alan/quotes.html
  { text: 'There are two ways to write error-free programs; only the third one works.', who: 'Alan Perlis' },
  // Three Men in a Boat, 1889: https://www.gutenberg.org/cache/epub/308/pg308-images.html
  { text: 'I like work: it fascinates me. I can sit and look at it for hours.', who: 'Jerome K. Jerome' },
  // Notes on the Analytical Engine, 1843: https://www.fourmilab.ch/babbage/sketch.html
  { text: 'The Analytical Engine weaves algebraical patterns just as the Jacquard-loom weaves flowers and leaves.', who: 'Ada Lovelace' },
  // The Tale of the Flopsy Bunnies, 1909: https://www.gutenberg.org/cache/epub/14220/pg14220-images.html
  { text: 'It is said that the effect of eating too much lettuce is “soporific.”', who: 'Beatrix Potter' },
  // RFC 1925, truth 8, 1996: https://www.rfc-editor.org/rfc/rfc1925.txt
  { text: 'It is more complicated than you think.', who: 'The Twelve Networking Truths' },
  // Moral Letters to Lucilius, letter 2, about 65, translated by Richard Gummere: https://en.wikisource.org/wiki/Moral_letters_to_Lucilius/Letter_2
  { text: 'Everywhere means nowhere.', who: 'Seneca' },
  // MIT News, on the Apollo software, 2009: https://news.mit.edu/2016/scene-at-mit-margaret-hamilton-apollo-code-0817
  { text: 'There was no choice but to be pioneers.', who: 'Margaret Hamilton' },
  // Bartleby, the Scrivener, 1853: https://www.gutenberg.org/files/11231/11231-h/11231-h.htm
  { text: 'I would prefer not to.', who: 'Bartleby, by Herman Melville' },
  // UNIX for Beginners, 1978: https://wolfram.schneider.org/bsd/7thEdManVol2/beginners/beginners.pdf
  { text: 'The most effective debugging tool is still careful thought, coupled with judiciously placed print statements.', who: 'Brian Kernighan' },
  // Stray Birds, no. 134, 1916: https://www.gutenberg.org/cache/epub/6524/pg6524-images.html
  { text: 'The roots below the earth claim no rewards for making the branches fruitful.', who: 'Rabindranath Tagore' },
  // Middlemarch, 1871: https://www.gutenberg.org/cache/epub/145/pg145-images.html
  { text: 'Among all forms of mistake, prophecy is the most gratuitous.', who: 'George Eliot' },
  // The Development of the C Language, 1993: https://www.bell-labs.com/usr/dmr/www/chist.html
  { text: 'C is quirky, flawed, and an enormous success.', who: 'Dennis Ritchie' },
  // Autobiography, 1791: https://www.gutenberg.org/cache/epub/20203/pg20203-images.html
  { text: 'I think I like a speckled ax best.', who: 'Benjamin Franklin' },
  // Maria Mitchell: Life, Letters, and Journals, 1896: https://www.gutenberg.org/cache/epub/10202/pg10202-images.html
  { text: 'We especially need imagination in science.', who: 'Maria Mitchell' },
  // Winnie-the-Pooh, 1926: https://www.gutenberg.org/cache/epub/67098/pg67098-images.html
  { text: 'I am a Bear of No Brain at All.', who: 'Winnie-the-Pooh, by A. A. Milne' },
  // Computing Machinery and Intelligence, 1950: https://www.abelard.org/turpap/turpap.php
  { text: 'We can only see a short distance ahead, but we can see plenty there that needs to be done.', who: 'Alan Turing' },
  // Letter to her sister, January 1796: https://www.gutenberg.org/files/42078/42078-h/42078-h.htm
  { text: 'I write only for fame, and without any view to pecuniary emolument.', who: 'Jane Austen' },
  // Notes on Programming in C, 1989: https://www.lysator.liu.se/c/pikestyle.html
  { text: 'Fancy algorithms are slow when n is small, and n is usually small.', who: 'Rob Pike' },
  // Essays, book 3, 1588, translated by Charles Cotton: https://www.gutenberg.org/cache/epub/3600/pg3600-images.html
  { text: 'When upon stilts, we must yet walk with our legs.', who: 'Michel de Montaigne' },
  // How to Live on 24 Hours a Day, 1908: https://www.gutenberg.org/cache/epub/2274/pg2274-images.html
  { text: 'The chief beauty about the constant supply of time is that you cannot waste it in advance.', who: 'Arnold Bennett' },
  // Through the Looking-Glass, 1871: https://www.gutenberg.org/files/12/12-h/12-h.htm
  { text: 'It takes all the running you can do, to keep in the same place.', who: 'The Red Queen, by Lewis Carroll' },
  // Passages from the Life of a Philosopher, 1864: https://www.gutenberg.org/cache/epub/57532/pg57532-images.html
  { text: 'I am not able rightly to apprehend the kind of confusion of ideas that could provoke such a question.', who: 'Charles Babbage' },
  // The Discovery of Radium, 1921: https://sourcebooks.fordham.edu/mod/curie-radium.asp
  { text: 'We must not forget that when radium was discovered no one knew that it would prove useful in hospitals.', who: 'Marie Curie' },
  // Pudd’nhead Wilson, 1894: https://www.gutenberg.org/cache/epub/102/pg102-images.html
  { text: 'When angry, count four; when very angry, swear.', who: 'Mark Twain' },
  // Announcing Linux, 1991: https://www.cs.cmu.edu/~awb/linux.history.html
  { text: 'I’m doing a (free) operating system (just a hobby, won’t be big and professional like gnu).', who: 'Linus Torvalds' },
  // Notebooks, no. 1195, translated by Jean Paul Richter: https://www.gutenberg.org/cache/epub/5000/pg5000-images.html
  { text: 'Patience serves us against insults precisely as clothes do against the cold.', who: 'Leonardo da Vinci' },
  // Poems, first line, 1891: https://www.gutenberg.org/cache/epub/12242/pg12242-images.html
  { text: 'I’m nobody! Who are you?', who: 'Emily Dickinson' },
  // Structure and Interpretation of Computer Programs, preface, 1985: https://mitp-content-server.mit.edu/books/content/sectbyfn/books_pres_0/6515/sicp.zip/full-text/book/book-Z-H-7.html
  { text: 'Programs must be written for people to read, and only incidentally for machines to execute.', who: 'Harold Abelson and Gerald Jay Sussman' },
  // The Wind in the Willows, 1908: https://www.gutenberg.org/cache/epub/289/pg289-images.html
  { text: 'There is nothing—absolute nothing—half so much worth doing as simply messing about in boats.', who: 'The Water Rat, by Kenneth Grahame' },
  // The Book of Tea, 1906: https://www.gutenberg.org/cache/epub/769/pg769-images.html
  { text: 'Those who cannot feel the littleness of great things in themselves are apt to overlook the greatness of little things in others.', who: 'Okakura Kakuzō' },
  // His own page, on a 1977 memo: https://www-cs-faculty.stanford.edu/~knuth/faq.html
  { text: 'Beware of bugs in the above code; I have only proved it correct, not tried it.', who: 'Donald Knuth' },
  // Henry IV, Part 1, act 3, scene 1, about 1597: https://www.gutenberg.org/cache/epub/1516/pg1516-images.html
  { text: 'But will they come when you do call for them?', who: 'Hotspur, by William Shakespeare' },
  // Introduction to Frankenstein, 1831: https://www.gutenberg.org/cache/epub/42324/pg42324-images.html
  { text: 'Invention, it must be humbly admitted, does not consist in creating out of void, but out of chaos.', who: 'Mary Shelley' },
  // The Devil’s Dictionary, “Patience”, 1911: https://www.gutenberg.org/cache/epub/972/pg972-images.html
  { text: 'Patience, n. A minor form of despair, disguised as a virtue.', who: 'Ambrose Bierce' },
  // Reflections on Trusting Trust, 1984: https://www.cs.cmu.edu/~rdriley/487/papers/Thompson_1984_ReflectionsonTrustingTrust.pdf
  { text: 'You can’t trust code that you did not totally create yourself.', who: 'Ken Thompson' },
  // Walden, 1854: https://www.gutenberg.org/files/205/205-h/205-h.htm
  { text: 'I love a broad margin to my life.', who: 'Henry David Thoreau' },
  // A Room of One’s Own, 1929: https://gutenberg.net.au/ebooks02/0200791h.html
  { text: 'One cannot think well, love well, sleep well, if one has not dined well.', who: 'Virginia Woolf' },
  // The Sign of the Four, 1890: https://www.gutenberg.org/cache/epub/2097/pg2097-images.html
  { text: 'Give me problems, give me work.', who: 'Sherlock Holmes, by Arthur Conan Doyle' },
  // Meditations, book 5, about 175, translated by George Long: https://www.gutenberg.org/cache/epub/15877/pg15877-images.html
  { text: 'I am rising to the work of a human being.', who: 'Marcus Aurelius' },
  // The Perl manual: https://perldoc.perl.org/perl
  { text: 'The three principal virtues of a programmer are Laziness, Impatience, and Hubris.', who: 'The Perl manual' },
  // Anne of Green Gables, 1908: https://www.gutenberg.org/cache/epub/45/pg45-images.html
  { text: 'Isn’t it nice to think that tomorrow is a new day with no mistakes in it yet?', who: 'Anne Shirley, by L. M. Montgomery' },
  // Reginald, 1904: https://www.gutenberg.org/cache/epub/2830/pg2830-images.html
  { text: 'The cook was a good cook, as cooks go; and as cooks go she went.', who: 'Saki' },
  // Man-Computer Symbiosis, 1960: https://groups.csail.mit.edu/medg/people/psz/Licklider.html
  { text: 'About 85 per cent of my “thinking” time was spent getting into a position to think.', who: 'J. C. R. Licklider' },
  // Don Quixote, part 2, 1615, translated by John Ormsby: https://www.gutenberg.org/cache/epub/996/pg996-images.html
  { text: 'There is no book so bad but it has something good in it.', who: 'The bachelor Carrasco, by Miguel de Cervantes' },
  // Experience, in Essays: Second Series, 1844: https://www.gutenberg.org/cache/epub/2945/pg2945-images.html
  { text: 'Everything good is on the highway.', who: 'Ralph Waldo Emerson' },
  // David Copperfield, 1850: https://www.gutenberg.org/cache/epub/766/pg766-images.html
  { text: 'Procrastination is the thief of time. Collar him!', who: 'Mr. Micawber, by Charles Dickens' },
  // The Compleat Angler, 1653: https://www.gutenberg.org/cache/epub/683/pg683-images.html
  { text: 'As no man is born an artist, so no man is born an angler.', who: 'Izaak Walton' },
  // The Importance of Being Earnest, 1895: https://www.gutenberg.org/cache/epub/844/pg844-images.html
  { text: 'The truth is rarely pure and never simple.', who: 'Algernon, by Oscar Wilde' },
  // What’s Wrong with the World, 1910: https://www.gutenberg.org/cache/epub/1717/pg1717-images.html
  { text: 'If a thing is worth doing, it is worth doing badly.', who: 'G. K. Chesterton' },
  // Diary, 1660s: https://www.gutenberg.org/cache/epub/4200/pg4200-images.html
  { text: 'And so to bed.', who: 'Samuel Pepys' },
];

/** The quote for a time's local day: the same everywhere, and each comes round once before any repeats. */
export function quoteForDay(time: number) {
  const date = new Date(time);
  const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
  return QUOTES[day % QUOTES.length];
}
