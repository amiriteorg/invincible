/// What `SnippetGenerator::create` makes, but stemming only the words that can be one of the query's: a snippet reads every
/// word of a page, and stemming them was most of its cost.
fn snippets(searcher: &Searcher, query: &dyn Query, field: Field, max_chars: usize) -> Result<SnippetGenerator> {
    let mut terms = BTreeMap::new();
    query.query_terms(&mut |term, _| {
        if term.field() == field
            && let Some(text) = term.value().as_str()
        {
            terms.insert(text.to_owned(), term.clone());
        }
    });
    let mut scores = BTreeMap::new();
    for (text, term) in terms {
        let found = searcher.doc_freq(&term)?;
        if found > 0 {
            scores.insert(text, 1.0 / (1.0 + found as Score));
        }
    }
    let analyzer = TextAnalyzer::builder(SimpleTokenizer::default())
        .filter(RemoveLongFilter::limit(40))
        .filter(LowerCaser)
        .filter(AsciiFoldingFilter)
        .filter(StartsLike(scores.keys().filter_map(|text| text.chars().next()).collect()))
        .filter(Stemmer::new(Language::English))
        .build();
    Ok(SnippetGenerator::new(scores, analyzer, field, max_chars))
}

/// Empties every word that starts with none of these letters. Stemming a word leaves its first letter as it is, so such a
/// word is none of the query's either way. It stays in its place, as a snippet is cut by where the words are.
#[derive(Clone)]
struct StartsLike(Arc<[char]>);

#[derive(Clone)]
struct StartsLikeFilter<T> {
    letters: Arc<[char]>,
    inner: T,
}

struct StartsLikeStream<T> {
    letters: Arc<[char]>,
    tail: T,
}

impl TokenFilter for StartsLike {
    type Tokenizer<T: Tokenizer> = StartsLikeFilter<T>;

    fn transform<T: Tokenizer>(self, inner: T) -> StartsLikeFilter<T> {
        StartsLikeFilter { letters: self.0, inner }
    }
}

impl<T: Tokenizer> Tokenizer for StartsLikeFilter<T> {
    type TokenStream<'a> = StartsLikeStream<T::TokenStream<'a>>;

    fn token_stream<'a>(&'a mut self, text: &'a str) -> Self::TokenStream<'a> {
        StartsLikeStream { letters: self.letters.clone(), tail: self.inner.token_stream(text) }
    }
}

impl<T: TokenStream> TokenStream for StartsLikeStream<T> {
    fn advance(&mut self) -> bool {
        if !self.tail.advance() {
            return false;
        }
        let token = self.tail.token_mut();
        // Folding makes some letters capitals ("ʀ"), and a snippet looks a word up in lower case.
        let first = token.text.chars().next().and_then(|letter| letter.to_lowercase().next());
        if !first.is_some_and(|letter| self.letters.contains(&letter)) {
            token.text.clear();
        }
        true
    }

    fn token(&self) -> &Token {
        self.tail.token()
    }

    fn token_mut(&mut self) -> &mut Token {
        self.tail.token_mut()
    }
}

#[cfg(test)]
mod starts_like {
    use super::*;

    #[test]
    fn stemming_leaves_the_first_letter() {
        let mut stemmer =
            TextAnalyzer::builder(SimpleTokenizer::default()).filter(Stemmer::new(Language::English)).build();
        let letters: Vec<char> = ('a'..='z').collect();
        let mut words: Vec<String> = letters.iter().map(char::to_string).collect();
        let mut last = words.clone();
        for _ in 0..3 {
            last = last.iter().flat_map(|w| letters.iter().map(move |c| format!("{w}{c}"))).collect();
            words.extend(last.iter().cloned());
        }
        let endings = ["s", "ies", "ied", "ed", "eedly", "ing", "ingly", "ly", "ational", "iveness", "ment", "e", "ll"];
        words.extend(words[..26 + 676].to_vec().iter().flat_map(|w| endings.map(|e| format!("{w}{e}"))));
        for word in words {
            let mut stems = Vec::new();
            stemmer.token_stream(&word).process(&mut |t| stems.push(t.text.clone()));
            assert_eq!(stems.len(), 1);
            assert_eq!(stems[0].chars().next(), word.chars().next(), "{word}");
        }
    }
}

