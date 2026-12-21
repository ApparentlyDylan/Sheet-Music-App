// Built-in suggestions for the Education and Tags drop-downs: [value, group].
// The group shows beside each entry. Anything else can still be typed in.

const range = (from, to, fmt) => Array.from({ length: to - from + 1 }, (_, i) => fmt(from + i));

export const EDUCATION = [
  ...['Beginner', 'Early elementary', 'Elementary', 'Late elementary', 'Early intermediate', 'Intermediate',
    'Late intermediate', 'Early advanced', 'Advanced', 'Professional'].map(v => [v, 'Level']),
  ['ABRSM Initial', 'ABRSM'], ...range(1, 8, n => [`ABRSM Grade ${n}`, 'ABRSM']),
  ['ABRSM ARSM', 'ABRSM'], ['DipABRSM', 'ABRSM'], ['LRSM', 'ABRSM'], ['FRSM', 'ABRSM'],
  ['Trinity Initial', 'Trinity'], ...range(1, 8, n => [`Trinity Grade ${n}`, 'Trinity']),
  ['ATCL', 'Trinity'], ['LTCL', 'Trinity'], ['FTCL', 'Trinity'],
  ['RCM Preparatory A', 'RCM'], ['RCM Preparatory B', 'RCM'], ...range(1, 10, n => [`RCM Level ${n}`, 'RCM']), ['RCM ARCT', 'RCM'],
  ['AMEB Preliminary', 'AMEB'], ...range(1, 8, n => [`AMEB Grade ${n}`, 'AMEB']), ['AMusA', 'AMEB'], ['LMusA', 'AMEB'],
  ['Exam piece', 'Use'], ['Exam list A', 'Use'], ['Exam list B', 'Use'], ['Exam list C', 'Use'],
  ['Technical work', 'Use'], ['Scales & arpeggios', 'Use'], ['Etude', 'Use'], ['Sight-reading', 'Use'], ['Aural', 'Use'],
  ['Theory', 'Use'], ['Method book', 'Use'], ['Teaching piece', 'Use'], ['Lesson', 'Use'], ['Homework', 'Use'],
  ['Competition', 'Use'], ['Audition', 'Use'], ['Masterclass', 'Use'], ['Jury', 'Use'],
];

export const TAGS = [
  ...['Learning', 'Practicing', 'Polishing', 'Memorized', 'Performance ready', 'Repertoire', 'Review', 'Wishlist',
    'Favorite', 'Warm-up'].map(v => [v, 'Progress']),
  ...['Concert', 'Recital', 'Gig', 'Encore', 'Church', 'Wedding', 'Funeral', 'Christmas', 'Easter', 'Holiday',
    'Background music', 'Party'].map(v => [v, 'Occasion']),
  ...['Solo', 'Duet', 'Four hands', 'Accompaniment', 'Chamber music', 'Ensemble', 'Choir', 'Orchestra', 'Band',
    'Lead sheet', 'Fake book', 'Arrangement', 'Transcription', 'Original', 'Lyrics'].map(v => [v, 'Format']),
  ...['Easy', 'Short', 'Long', 'Slow', 'Fast', 'Loud', 'Quiet', 'Upbeat', 'Calm', 'Sad', 'Romantic'].map(v => [v, 'Character']),
];
