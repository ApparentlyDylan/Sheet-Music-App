// Built-in composer catalog for the Composers drop-down: [name, years].
export const COMPOSERS = [
  // Medieval & Renaissance
  ['Hildegard von Bingen', '1098–1179'], ['Guillaume de Machaut', 'c.1300–1377'], ['Josquin des Prez', 'c.1450–1521'],
  ['Thomas Tallis', 'c.1505–1585'], ['Giovanni Pierluigi da Palestrina', '1525–1594'], ['Orlande de Lassus', '1532–1594'],
  ['William Byrd', '1543–1623'], ['Tomás Luis de Victoria', '1548–1611'], ['John Dowland', '1563–1626'],
  ['Claudio Monteverdi', '1567–1643'], ['Jan Pieterszoon Sweelinck', '1562–1621'], ['Orlando Gibbons', '1583–1625'],
  // Baroque
  ['Heinrich Schütz', '1585–1672'], ['Girolamo Frescobaldi', '1583–1643'], ['Jean-Baptiste Lully', '1632–1687'],
  ['Dieterich Buxtehude', 'c.1637–1707'], ['Arcangelo Corelli', '1653–1713'], ['Johann Pachelbel', '1653–1706'],
  ['Henry Purcell', '1659–1695'], ['Alessandro Scarlatti', '1660–1725'], ['François Couperin', '1668–1733'],
  ['Tomaso Albinoni', '1671–1751'], ['Antonio Vivaldi', '1678–1741'], ['Georg Philipp Telemann', '1681–1767'],
  ['Jean-Philippe Rameau', '1683–1764'], ['Johann Sebastian Bach', '1685–1750'], ['George Frideric Handel', '1685–1759'],
  ['Domenico Scarlatti', '1685–1757'], ['Giovanni Battista Pergolesi', '1710–1736'],
  // Classical
  ['Carl Philipp Emanuel Bach', '1714–1788'], ['Christoph Willibald Gluck', '1714–1787'], ['Joseph Haydn', '1732–1809'],
  ['Johann Christian Bach', '1735–1782'], ['Luigi Boccherini', '1743–1805'], ['Antonio Salieri', '1750–1825'],
  ['Muzio Clementi', '1752–1832'], ['Wolfgang Amadeus Mozart', '1756–1791'], ['Ludwig van Beethoven', '1770–1827'],
  ['Johann Nepomuk Hummel', '1778–1837'], ['Anton Diabelli', '1781–1858'], ['Carl Czerny', '1791–1857'],
  ['Friedrich Kuhlau', '1786–1832'], ['Fernando Sor', '1778–1839'], ['Mauro Giuliani', '1781–1829'],
  // Romantic
  ['Niccolò Paganini', '1782–1840'], ['Carl Maria von Weber', '1786–1826'], ['Gioachino Rossini', '1792–1868'],
  ['Franz Schubert', '1797–1828'], ['Gaetano Donizetti', '1797–1848'], ['Vincenzo Bellini', '1801–1835'],
  ['Hector Berlioz', '1803–1869'], ['Mikhail Glinka', '1804–1857'], ['Fanny Mendelssohn', '1805–1847'],
  ['Felix Mendelssohn', '1809–1847'], ['Frédéric Chopin', '1810–1849'], ['Robert Schumann', '1810–1856'],
  ['Franz Liszt', '1811–1886'], ['Charles-Valentin Alkan', '1813–1888'], ['Richard Wagner', '1813–1883'],
  ['Giuseppe Verdi', '1813–1901'], ['Clara Schumann', '1819–1896'], ['Jacques Offenbach', '1819–1880'],
  ['César Franck', '1822–1890'], ['Bedřich Smetana', '1824–1884'], ['Anton Bruckner', '1824–1896'],
  ['Johann Strauss II', '1825–1899'], ['Stephen Foster', '1826–1864'], ['Johannes Brahms', '1833–1897'],
  ['Alexander Borodin', '1833–1887'], ['Camille Saint-Saëns', '1835–1921'], ['Léo Delibes', '1836–1891'],
  ['Mily Balakirev', '1837–1910'], ['Max Bruch', '1838–1920'], ['Georges Bizet', '1838–1875'],
  ['Modest Mussorgsky', '1839–1881'], ['Pyotr Ilyich Tchaikovsky', '1840–1893'], ['Antonín Dvořák', '1841–1904'],
  ['Emmanuel Chabrier', '1841–1894'], ['Jules Massenet', '1842–1912'], ['Arthur Sullivan', '1842–1900'],
  ['Edvard Grieg', '1843–1907'], ['Nikolai Rimsky-Korsakov', '1844–1908'], ['Gabriel Fauré', '1845–1924'],
  ['Engelbert Humperdinck', '1854–1921'], ['Leoš Janáček', '1854–1928'], ['Ernest Chausson', '1855–1899'],
  ['Edward Elgar', '1857–1934'], ['Cécile Chaminade', '1857–1944'], ['Giacomo Puccini', '1858–1924'],
  ['Isaac Albéniz', '1860–1909'], ['Hugo Wolf', '1860–1903'], ['Gustav Mahler', '1860–1911'],
  ['Edward MacDowell', '1860–1908'], ['Claude Debussy', '1862–1918'], ['Frederick Delius', '1862–1934'],
  ['Richard Strauss', '1864–1949'], ['Jean Sibelius', '1865–1957'], ['Carl Nielsen', '1865–1931'],
  ['Alexander Glazunov', '1865–1936'], ['Paul Dukas', '1865–1935'], ['Erik Satie', '1866–1925'],
  ['Enrique Granados', '1867–1916'], ['Amy Beach', '1867–1944'], ['Scott Joplin', 'c.1868–1917'],
  // 20th century & later
  ['Alexander Scriabin', '1872–1915'], ['Ralph Vaughan Williams', '1872–1958'], ['Sergei Rachmaninoff', '1873–1943'],
  ['Max Reger', '1873–1916'], ['Gustav Holst', '1874–1934'], ['Arnold Schoenberg', '1874–1951'],
  ['Charles Ives', '1874–1954'], ['Maurice Ravel', '1875–1937'], ['Manuel de Falla', '1876–1946'],
  ['Ottorino Respighi', '1879–1936'], ['Béla Bartók', '1881–1945'], ['George Enescu', '1881–1955'],
  ['Igor Stravinsky', '1882–1971'], ['Zoltán Kodály', '1882–1967'], ['Karol Szymanowski', '1882–1937'],
  ['Anton Webern', '1883–1945'], ['Alban Berg', '1885–1935'], ['Heitor Villa-Lobos', '1887–1959'],
  ['Nadia Boulanger', '1887–1979'], ['Sergei Prokofiev', '1891–1953'], ['Lili Boulanger', '1893–1918'],
  ['Darius Milhaud', '1892–1974'], ['Arthur Honegger', '1892–1955'], ['Paul Hindemith', '1895–1963'],
  ['Carl Orff', '1895–1982'], ['George Gershwin', '1898–1937'], ['Francis Poulenc', '1899–1963'],
  ['Duke Ellington', '1899–1974'], ['Aaron Copland', '1900–1990'], ['Kurt Weill', '1900–1950'],
  ['Joaquín Rodrigo', '1901–1999'], ['William Walton', '1902–1983'], ['Aram Khachaturian', '1903–1978'],
  ['Dmitri Kabalevsky', '1904–1987'], ['Dmitri Shostakovich', '1906–1975'], ['Olivier Messiaen', '1908–1992'],
  ['Samuel Barber', '1910–1981'], ['Benjamin Britten', '1913–1976'], ['Leonard Bernstein', '1918–1990'],
  ['Astor Piazzolla', '1921–1992'], ['György Ligeti', '1923–2006'], ['Henri Dutilleux', '1916–2013'],
  ['John Williams', '1932–'], ['Arvo Pärt', '1935–'], ['Steve Reich', '1936–'], ['Philip Glass', '1937–'],
  ['John Rutter', '1945–'], ['John Adams', '1947–'], ['Ennio Morricone', '1928–2020'], ['Hans Zimmer', '1957–'],
  ['Eric Whitacre', '1970–'], ['Ludovico Einaudi', '1955–'], ['Yann Tiersen', '1970–'], ['Joe Hisaishi', '1950–'],
  ['Traditional', ''], ['Anonymous', ''],
];

// Alphabetical by surname ("Johann Strauss II" → Strauss), as composer lists usually are.
const surname = (n) => n.replace(/\s+(I|II|III|Jr\.?|Sr\.?)$/, '').split(/\s+/).pop()
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
COMPOSERS.sort((a, b) => surname(a[0]).localeCompare(surname(b[0])) || a[0].localeCompare(b[0]));
