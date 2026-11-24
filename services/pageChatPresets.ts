/**
 * Ready-made messages for the Page chat: the corrections a teacher asks for most often when the AI got a page wrong
 * (skipped questions, missing solutions, wrong options or answers, stray symbols, mixed languages ...).
 *
 * A click puts the message in the box, the teacher can edit it and press Send. Messages that need the original page
 * are left out when the page has no scan, and the counts and question numbers come from the page itself.
 *
 * Pure functions with no imports, so the screen and the tests share them.
 */

export interface PagePreset {
  id: string;
  /** Short text on the button. */
  label: string;
  /** What is put in the message box. */
  message: string;
  /** Shown under "More" instead of in the first row. */
  more?: boolean;
}

export interface PagePresetContext {
  /** Questions currently extracted from this page. */
  questionCount: number;
  /** Question numbers whose solution is missing or only the answer, e.g. ["Q.6", "Q.7"]. */
  withoutSolution: string[];
  /** The page has its original scan or source text, so the AI can compare with it. */
  hasSource: boolean;
}

const MAX_NAMED = 12;
const questions = (n: number) => `${n} question${n === 1 ? '' : 's'}`;

export function pageChatPresets({ questionCount, withoutSolution, hasSource }: PagePresetContext): PagePreset[] {
  const named = withoutSolution.length > MAX_NAMED
    ? `${withoutSolution.slice(0, MAX_NAMED).join(', ')} aur ${withoutSolution.length - MAX_NAMED} aur`
    : withoutSolution.join(', ');

  // Presets that compare with the original page; without a scan the AI has nothing to compare with.
  const withSource: PagePreset[] = [
    {
      id: 'skipped', label: 'Questions skip hue',
      message: questionCount
        ? `Is page par jitne questions chhape hain, sabko upar se neeche tak ginke dekho. Abhi list mein sirf ${questions(questionCount)} hain. Jo question skip ho gaya hai use (printed number ke saath) scan se dekhkar add karo, options, answer aur solution ke saath. Jo question pehle se list mein hai use dobara mat jodna.`
        : 'Abhi is page ki list mein koi question nahi hai. Page ke sabhi questions upar se neeche tak scan se dekhkar add karo, printed number, options, answer aur solution ke saath.',
    },
    {
      id: 'options', label: 'Options galat',
      message: 'Kuch questions ke options galat ya aage-peeche ho gaye hain. Har question ke sabhi options ko scan se milao aur jo alag hain unhe sahi karo. Option ke aage ka (a)/(b)/(c)/(d) label text mein mat rakhna.',
    },
    {
      id: 'answer', label: 'Answer galat',
      message: 'Har question ka answer scan se check karo: jis option ke saamne hara ✓ hai wahi sahi answer hai, laal ✗ wale galat hain. Jahan answer scan se alag ho use sahi karo, baaki mat chhedna.',
    },
    {
      id: 'passage', label: 'Passage missing',
      message: 'Kuch questions ke saath unka passage / directions / data nahi aaya hai. Page par jo passage (comprehension, cloze test, directions ya table/data) chhapa hai use scan se dekhkar poora, bina badle, un sabhi questions ke text ke shuru mein jodo jo us passage par based hain. Jo question pehle se passage ke saath hai use mat chhedna.',
    },
    {
      id: 'passage-language', label: 'Passage ki bhasha galat', more: true,
      message: 'Passage ki bhasha galat hai: English paper ke passage ko Hindi mein translate kar diya gaya hai (ya Hindi paper ke passage ko English mein). Passage wahi original bhasha mein rehna chahiye jo page par chhapi hai, aur language paper mein Hindi aur English dono fields mein wahi original text hona chahiye. Jahan passage galat bhasha mein hai use scan ke original text se badlo.',
    },
  ];

  const solutions: PagePreset = {
    id: 'solutions', label: 'Solution missing',
    message: withoutSolution.length
      ? `In questions ka solution sahi nahi hai (sirf answer ya bahut chhota text hai): ${named}. Har ek ka poora step-by-step solution Hindi aur English dono mein likho. Solution mein option letter (A/B/C/D) mat likhna.`
      : 'Jin questions ka solution missing hai ya sirf answer likha hai, unka poora step-by-step solution Hindi aur English dono mein likho. Solution mein option letter (A/B/C/D) mat likhna.',
  };

  const rest: PagePreset[] = [
    ...(hasSource ? [{
      id: 'incomplete', label: 'Question adhoora', more: true,
      message: 'Kuch questions ka text ya options adhoora ya kata hua hai. Scan se dekhkar unhe poora karo. Jo saaf padha na jaye use guess mat karna.',
    }] : []),
    {
      id: 'symbols', label: 'Faltu symbols', more: true,
      message: 'Questions aur options se page ke faltu nishaan hata do: akela "/", "Ans", ✓ ✗ ke nishaan aur option ke aage ke (a)/(b)/(c)/(d) label. Baaki text bilkul mat badalna.',
    },
    {
      id: 'language', label: 'Hindi/English mix', more: true,
      message: 'Hindi wale fields mein sirf Hindi aur English wale fields mein sirf English rakho (options aur solution mein bhi). Jahan ek hi field mein dono bhasha mili hui hain unhe alag-alag karo. English ya Hindi language ke papers mein dono fields mein original bhasha hi rehni chahiye.',
    },
    {
      id: 'numbers', label: 'Question number galat', more: true,
      message: 'Question ke numbers (printed reference) page par chhape numbers ke hisaab se aur usi order mein sahi karo.',
    },
    {
      id: 'duplicates', label: 'Duplicate questions', more: true,
      message: 'Agar koi question is page par do baar aa gaya hai to extra copy hata do. Sirf dusri copy remove karo, pehli rehne do.',
    },
    {
      id: 'math', label: 'Formula/symbol galat', more: true,
      message: 'Questions aur options ke formulas, math symbols aur special characters ko dekhkar sahi karo (LaTeX theek karo). Jo text sahi hai use mat badalna.',
    },
    ...(hasSource ? [
      {
        id: 'count', label: 'Kitne questions hain?', more: true,
        message: `Is page par kul kitne questions hain aur unke printed numbers kya hain? Meri list ke ${questions(questionCount)} se milao aur batao kaun se numbers missing hain. Abhi kuch badalna nahi, sirf batao.`,
      },
      {
        id: 'figures', label: 'Figure wale questions', more: true,
        message: 'Is page ke kaun se questions mein figure ya diagram hai? Sirf question number batao. Figure ko khud mat badalna.',
      },
    ] : []),
  ];

  return [...(hasSource ? withSource : []), solutions, ...rest];
}
