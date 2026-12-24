interface Quote {
  text: string;
  who: string;
  /** Their X account, without the @. */
  handle: string;
  /** The page it was said on. */
  source: string;
}

/** To add a quote, add one entry: the exact words from the page in `source`, not next to another by the same person. */
export const QUOTES: readonly Quote[] = [
  // own blog, January 2025
  { text: 'It’s easy to build a demo, but hard to build a product.', who: 'Chip Huyen', handle: 'chipro', source: 'https://huyenchip.com/2025/01/16/ai-engineering-pitfalls.html' },
  // Contrary Research interview, April 2025
  { text: 'No professional software developer would ever say, "I\'m going to build all of Airbnb in one PR."', who: 'Zach Lloyd', handle: 'zachlloydtweets', source: 'https://research.contrary.com/report/zach-lloyd-developers-as-tech-leads-for-agents' },
  // Drew Breunig, 2024-03
  { text: 'Buzzwords describe what you already intuitively know.', who: 'Drew Breunig', handle: 'dbreunig', source: 'https://www.dbreunig.com/2020/02/28/how-to-build-a-buzzword.html' },
  // Riley Goodside, 2024-09
  { text: 'Just say what you want and pray.', who: 'Riley Goodside', handle: 'goodside', source: 'https://twitter.com/goodside/status/1834975429960011851' },
  // Conversations with Tyler, episode 221, 2024
  { text: 'We periodically delete all recurring meetings because it seems very hard for people to subtract.', who: 'Tobi Lütke', handle: 'tobi', source: 'https://conversationswithtyler.com/episodes/tobi-lutke' },
  // Armin Ronacher, 2026-10
  { text: 'As fun as AI is, we built so much bad software over the last 30 years, and now the universe is punishing us for our sins.', who: 'Armin Ronacher', handle: 'mitsuhiko', source: 'https://twitter.com/mitsuhiko/status/2113207589978636646' },
  // "After Automation", Every, May 2026
  { text: 'It is obvious how little agency even the best models have if you spend 10 minutes with a toddler.', who: 'Dan Shipper', handle: 'danshipper', source: 'https://every.to/chain-of-thought/after-automation' },
  // Steve Krouse, 2025-07
  { text: 'When you vibe code, you are incurring tech debt as fast as the LLM can spit it out.', who: 'Steve Krouse', handle: 'stevekrouse', source: 'https://blog.val.town/vibe-code' },
  // François Chollet, 2025-10
  { text: 'To really understand a concept, you have to "invent" it yourself in some capacity.', who: 'François Chollet', handle: 'fchollet', source: 'https://x.com/fchollet/status/1983279755823853724' },
  // essay, July 2026
  { text: 'An agent is a computer you can give responsibility to.', who: 'Parsa Khazaeepoul', handle: 'ParsaKhaz', source: 'https://kparsa.com/essays/a-computer-you-can-give-responsibility-to' },
  // Cognition blog, Multi-Agents: What's Actually Working, April 2026
  { text: 'Agents assume they share state with their children when they don’t.', who: 'Walden Yan', handle: 'walden_yan', source: 'https://cognition.com/blog/multi-agents-working' },
  // X, Dec 19 2026
  { text: 'Building good software has always been rare, and AI doesn’t change that', who: 'Tyler Brown', handle: 'tbrownio', source: 'https://x.com/tbrownio/status/2134152205808845087' },
  // Turing Post interview, 2026
  { text: 'The more you empower people to build, the more they’ll build things other than slop.', who: 'Clem Delangue', handle: 'ClementDelangue', source: 'https://www.turingpost.com/p/clem-delangue-hugging-face-ai-builders' },
  // Own blog post 'Do they deserve the gift of your keystrokes?'
  { text: 'There are a finite number of keystrokes left in your hands before you die.', who: 'Scott Hanselman', handle: 'shanselman', source: 'https://www.hanselman.com/blog/do-they-deserve-the-gift-of-your-keystrokes' },
  // AI Engineer World's Fair 2025 talk (automatic transcript)
  { text: 'The hardest thing about software development is not the code.', who: 'Eno Reyes', handle: 'EnoReyes', source: 'https://lawwu.github.io/transcripts/iheWKg2Tkrk.html' },
  // Training Data podcast (Sequoia), 2025
  { text: 'If you over optimize for the present capabilities, you’re going to enter a local maxima that is quite hard to move out of.', who: 'Amjad Masad', handle: 'amasad', source: 'https://sequoiacap.com/podcast/training-data-amjad-masad' },
  // DEV post, DevRel in the Age of AI Is A Search for Meaning, July 2026
  { text: 'In an age of LinkedIn slop, people react well to words written by a human and printed out on dead trees.', who: 'Sam Bhagwat', handle: 'calcsam', source: 'https://dev.to/dailycontext/devrel-in-the-age-of-ai-is-a-search-for-meaning-2j91' },
  // Training Data podcast, Sequoia
  { text: 'There’s a lot of expertise that comes from really understanding a problem deeply and interacting with it over a long time.', who: 'Will Brown', handle: 'willcb', source: 'https://www.sequoiacap.com/podcast/building-the-github-for-rl-environments-prime-intellects-will-brown-johannes-hagemann' },
  // The Cognitive Revolution podcast, October 2023
  { text: "I quickly realized I didn't like reading other people's code.", who: 'Yohei Nakajima', handle: 'yoheinakajima', source: 'https://www.cognitiverevolution.ai/ai-agents-vc-insights-on-ai-and-building-in-public-with-yohei-nakajima-creator-of-babyagi' },
  // MLOps Community podcast #370, April 2026
  { text: 'It was never true that if you doubled an engineering team, you doubled output.', who: 'Mihail Eric', handle: 'mihail_eric', source: 'https://home.mlops.community/public/videos/the-modern-software-engineer' },
  // AI Engineer World's Fair 2025 talk (automatic transcript)
  { text: 'May your vibes be immaculate.', who: 'Ian Butler', handle: 'KinglyCrow', source: 'https://ai.engineer/talks/g03m-WFEu1U-improve-your-vibe-coding' },
  // MLOps Community podcast, 2026
  { text: "Nobody knows what's happening six months from now in the AI field.", who: 'David Soria Parra', handle: 'dsp_', source: 'https://home.mlops.community/home/videos/what-an-anthropic-engineer-thinks-about-mcp' },
  // article, October 2026
  { text: "If an agent is asking too many questions, it wasn't given enough answers up front.", who: 'Patrick Ellis', handle: 'PatOakEllis', source: 'https://patrickellis.io/articles/turn-claude-code-into-a-software-factory' },
  // AI & I podcast with Dan Shipper (Every), 2025
  { text: 'I think as a startup, your edge always has to be speed and focus.', who: 'Scott Wu', handle: 'ScottWu46', source: 'https://every.to/podcast/transcript-d605184b-b24e-49e5-878a-372e68ff8cdb' },
  // own blog, January 2018
  { text: 'If you were 100% confident about your work, then you wouldn’t be asking for feedback in the first place.', who: 'Greg Kamradt', handle: 'GregKamradt', source: 'https://www.gregkamradt.com/writing/How_awesome_people_have_taught_me%C2%A0to_make_things_happen' },
  // Fireside chat with Simon Willison, Jul 2026 (edited transcript)
  { text: "A codebase is a spec, and maybe it's the only copy of the spec that you have, because no one knows every branching part of the codebase.", who: 'Thariq Shihipar', handle: 'trq212', source: 'https://simonwillison.net/2026/Jul/21/cat-and-thariq/' },
  // AI & I podcast with Dan Shipper (Every), 2025
  { text: 'You need to be the vibes guy above the machine.', who: 'Guillermo Rauch', handle: 'rauchg', source: 'https://every.to/podcast/transcript-vercel-s-guillermo-rauch-on-what-comes-after-coding.md' },
  // "Professional Programming: The First 10 Years", thorstenball.com, May 2022
  { text: "Code has mass. Every additional line of code you don't need is ballast.", who: 'Thorsten Ball', handle: 'thorstenball', source: 'https://thorstenball.com/blog/2022/05/17/professional-programming-the-first-10-years/' },
  // own blog, advice to young people, June 2024
  { text: 'It turns out hard work is just the entry ticket.', who: 'Jason Liu', handle: 'jxnlco', source: 'https://jxnl.co/writing/2024/06/01/advice-to-young-people/' },
  // "Writing a good CLAUDE.md", HumanLayer blog, Nov 2025 (byline: Kyle)
  { text: "Never send an LLM to do a linter's job.", who: 'Kyle Mistele', handle: '0xblacklight', source: 'https://www.humanlayer.dev/blog/writing-a-good-claude-md' },
  // Josh Cohenzadeh, 2025-11
  { text: 'It has never been easier to build an MVP and in turn, it has never been harder to keep focus.', who: 'Josh Cohenzadeh', handle: 'jshchnz', source: 'https://www.josh.ing/blog/aidhd' },
  // Own essay on Gas Town, maggieappleton.com, 2026
  { text: 'You can move so fast you never stop to think.', who: 'Maggie Appleton', handle: 'Mappletons', source: 'https://maggieappleton.com/gastown' },
  // Lex Fridman Podcast #440, August 2024
  { text: 'And you can always rewrite the code later.', who: 'Pieter Levels', handle: 'levelsio', source: 'https://lexfridman.com/pieter-levels-transcript/' },
  // fast.ai blog, Build to Last, October 2025
  { text: 'Doing the same thing as everyone else in the same way as everyone else isn’t likely to do work that matters.', who: 'Jeremy Howard', handle: 'jeremyphoward', source: 'https://www.fast.ai/posts/2025-10-30-build-to-last.html' },
  // Interview with Timothé Frin at OpenAI DevDay, October 2025
  { text: 'You should actually have a prototype instead of a PRD.', who: 'Romain Huet', handle: 'romainhuet', source: 'https://timfrin.substack.com/p/inside-openais-path-to-accelerating' },
  // Greg Brockman, 2025-01
  { text: 'Manual inspection of data has probably the highest value-to-prestige ratio of any activity in machine learning.', who: 'Greg Brockman', handle: 'gdb', source: 'https://twitter.com/gdb/status/1622683988736479232' },
  // Steve Yegge, 2025-03
  { text: "It's like a wood chipper fueled by dollars.", who: 'Steve Yegge', handle: 'Steve_Yegge', source: 'https://twitter.com/Steve_Yegge/status/1898674257808515242' },
  // Own blog post 'Intentional Career Building'
  { text: "And don't invent problems just so you can create solutions to them.", who: 'Kent C. Dodds', handle: 'kentcdodds', source: 'https://kentcdodds.com/blog/intentional-career-building' },
  // David Crawshaw, 2025-06
  { text: 'The process of learning and experimenting with LLM-derived technology has been an exercise in humility.', who: 'David Crawshaw', handle: 'davidcrawshaw', source: 'https://crawshaw.io/blog/programming-with-agents' },
  // Training Data podcast (Sequoia), 2026
  { text: 'If you can focus, you can do anything.', who: 'Logan Kilpatrick', handle: 'OfficialLoganK', source: 'https://sequoiacap.com/podcast/google-deepminds-logan-kilpatrick-why-the-model-eats-the-harness' },
  // own blog, Your AI Product Needs Evals
  { text: 'You can never stop looking at data—no free lunch exists.', who: 'Hamel Husain', handle: 'HamelHusain', source: 'https://hamel.dev/blog/posts/evals/' },
  // "Stop Coding and Start Planning", Every, Nov 2025
  { text: 'AI made us sloppy because it made us forget how to plan.', who: 'Kieran Klaassen', handle: 'kieranklaassen', source: 'https://every.to/source-code/stop-coding-and-start-planning' },
  // Geoffrey Litt, 2025-10
  { text: "A surgeon isn't a manager, they do the actual work!", who: 'Geoffrey Litt', handle: 'geoffreylitt', source: 'https://www.geoffreylitt.com/2025/10/24/code-like-a-surgeon' },
  // LangChain blog, In the Loop column
  { text: 'LLMs cannot read minds - you need to give them the right information. Garbage in, garbage out.', who: 'Harrison Chase', handle: 'hwchase17', source: 'https://blog.langchain.com/the-rise-of-context-engineering/' },
  // Latent Space podcast, June 2025
  { text: 'The best research is obvious in retrospect.', who: 'Noam Brown', handle: 'polynoamial', source: 'https://www.latent.space/p/noam-brown' },
  // own blog, on product evals
  { text: 'First, write some evals; then, build systems that pass those evals.', who: 'Eugene Yan', handle: 'eugeneyan', source: 'https://eugeneyan.com/writing/eval-process/' },
  // Baseten interview, Oct 2025
  { text: 'Smart engineers are basically doing astrology when you have opinions on these models or these tools.', who: 'Dax Raad', handle: 'thdxr', source: 'https://www.baseten.co/blog/building-ai-agents-open-code-and-open-source-a-conversation-with-dax/' },
  // Own video 'How I code with AI changed a lot', 2026 (caption transcript)
  { text: "If I have a good dev on the team, I'm not telling them what file to edit.", who: 'Theo Browne', handle: 'theo', source: 'https://rosetta.to/u/t3dotgg/how-i-code-with-ai-changed-a-lot' },
  // X post, Dec 2026
  { text: 'build things that only you can build', who: 'Lauren Tan', handle: 'poteto', source: 'https://x.com/poteto/status/2132239697800048735' },
  // AI Engineer Summit, How We Build Effective Agents, February 2025 (automatic transcript)
  { text: "And that's why we always recommend to put yourself in the agent's context window.", who: 'Barry Zhang', handle: 'barry_zyj', source: 'https://gist.githubusercontent.com/hchen13/94cdd7bb8177db7e64ffd77e6c8689cd/raw' },
  // Erik Bernhardsson, 2024-09
  { text: 'Getting started is the product!', who: 'Erik Bernhardsson', handle: 'bernhardsson', source: 'https://erikbern.com/2024/09/27/its-hard-to-write-code-for-humans.html' },
  // Daily blog, February 2026
  { text: 'A benchmark is a single data point, not a comprehensive judgment.', who: 'Kwindla Hultman Kramer', handle: 'kwindla', source: 'https://www.daily.co/blog/benchmarking-llms-for-voice-agent-use-cases/' },
  // Own blog, Peak Complexity, 2018
  { text: 'The worst thing you can do is build a complexity mountain and not harvest the simplicity gains on the other side.', who: 'Simon Eskildsen', handle: 'Sirupsen', source: 'https://sirupsen.com/peak-complexity' },
  // Every, How Codex Happened interview, October 2026
  { text: 'Two weeks is eternity in software development these days.', who: 'Tibo Sottiaux', handle: 'thsottiaux', source: 'https://every.to/p/how-codex-happened/companion/transcripts.md?edition=gift' },
  // Own blog, Code you didn't write, October 2026, on writing code by hand
  { text: 'If you have bad taste, you make bad decisions slowly, and the slowness limits the damage.', who: 'Jared Palmer', handle: 'jaredpalmer', source: 'https://jaredpalmer.com/blog/code-you-didnt-write' },
  // Kent Beck, 2025-12
  { text: 'Not because the AI does the work, but because the AI collapses the search space.', who: 'Kent Beck', handle: 'KentBeck', source: 'https://tidyfirst.substack.com/p/the-bet-on-juniors-just-got-better' },
  // Ahead of AI newsletter, The State of LLMs 2025
  { text: 'There is a special satisfaction in struggling with a hard problem and finally seeing it work.', who: 'Sebastian Raschka', handle: 'rasbt', source: 'https://magazine.sebastianraschka.com/p/state-of-llms-2025' },
  // Software Engineering Daily, December 2025
  { text: 'AI people love inventing new words for existing concepts for the most part.', who: 'Samuel Colvin', handle: 'samuelcolvin', source: 'https://softwareengineeringdaily.com/wp-content/uploads/2025/11/SED18883-Pydantic-AI.txt' },
  // Lenny's Podcast, 'Bending the universe in your favor', 2024
  { text: 'If you think something needs to be done this year, it needs to be done this half.', who: 'Claire Vo', handle: 'clairevo', source: 'https://raw.githubusercontent.com/ChatPRD/lennys-podcast-transcripts/main/episodes/claire-vo/transcript.md' },
  // Latent Space podcast, January 2024
  { text: 'The only weird thing is that it works.', who: 'Steve Ruiz', handle: 'steveruizok', source: 'https://www.latent.space/p/tldraw' },
  // Boris Cherny, 2026-02
  { text: 'Engineering is changing and great engineers are more important than ever.', who: 'Boris Cherny', handle: 'bcherny', source: 'https://twitter.com/bcherny/status/2022762422302576970' },
  // Latent Space podcast, August 2025, on the word agent
  { text: "Most terms that can mean anything are just a vehicle for people's hopes and fears.", who: 'Jeff Huber', handle: 'jeffreyhuber', source: 'https://www.latent.space/p/chroma' },
  // Own site, Things I Believe
  { text: "It's hard to beat someone obsessed who is having fun", who: 'Lee Robinson', handle: 'leerob', source: 'https://leerob.com/beliefs' },
  // Stack Overflow Podcast, July 2024
  { text: 'In the end, RAG is just prompt engineering.', who: 'Jerry Liu', handle: 'jerryjliu0', source: 'https://stackoverflow.blog/2024/07/16/the-framework-helping-devs-build-llm-apps/' },
  // The a16z Show with Martin Casado, 2025
  { text: 'Nobody wants intelligence, period. I want something else, right?', who: 'Omar Khattab', handle: 'lateinteraction', source: 'https://podscripts.co/podcasts/the-a16z-show/how-foundation-models-evolved-a-phd-journey-through-ais-breakthrough-era' },
  // Own blog post on building his own OpenClaw, 2026
  { text: 'You don’t really understand plumbing until you’ve flooded your own basement.', who: 'Joel Hooks', handle: 'joelhooks', source: 'https://joelclaw.com/building-my-own-openclaw' },
  // Latent Space podcast, Apr 2026
  { text: 'The only fundamentally scarce thing is the synchronous human attention of my team.', who: 'Ryan Lopopolo', handle: '_lopopolo', source: 'https://www.latent.space/p/harness-eng' },
  // Ethan Mollick, 2024-12
  { text: 'Knowing when to use AI turns out to be a form of wisdom, not just technical knowledge.', who: 'Ethan Mollick', handle: 'emollick', source: 'https://www.oneusefulthing.org/p/15-times-to-use-ai-and-5-not-to' },
  // AI Engineer World's Fair 2025, talk on GPUs
  { text: 'You cannot bribe the laws of physics', who: 'Charles Frye', handle: 'charles_irl', source: 'https://lawwu.github.io/transcripts/transcript_y-UGrYbJsJk.html' },
  // "Fighting slop with slop" talk, AI Engineer, 2026
  { text: 'Code can be slop, writing cannot.', who: 'Vaibhav Gupta', handle: 'vaibcode', source: 'https://ai.engineer/talks/fighting-slop-with-slop' },
  // "Getting AI to Work in Complex Codebases", HumanLayer essay (GitHub)
  { text: "There's a certain type of person who is always looking for the one magic prompt that will solve all their problems. It doesn't exist.", who: 'Dex Horthy', handle: 'dexhorthy', source: 'https://raw.githubusercontent.com/humanlayer/advanced-context-engineering-for-coding-agents/main/ace-fca.md' },
  // Own blog post 'the task isn't the job'
  { text: 'When one kind of work becomes cheap, you finally get a good look at the work hiding behind it.', who: 'Sunil Pai', handle: 'threepointone', source: 'https://sunilpai.dev/posts/the-task-isnt-the-job/' },
  // Jasmine Sun, 2026-01
  { text: 'We are blind to the solutions we were never taught to see, asking for faster horses and never dreaming of cars.', who: 'Jasmine Sun', handle: 'jasminewsun', source: 'https://jasmi.news/p/claude-code' },
  // Moxie Marlinspike, 2024-04
  { text: "It's very fast to build something that's 90% of a solution.", who: 'Moxie Marlinspike', handle: 'moxie', source: 'https://twitter.com/moxie/status/1783932933717561486' },
  // AI Engineer World's Fair talk, 2025 (caption transcript)
  { text: 'The more simple you can drill down an idea, the faster you can kind of build.', who: 'Hassan El Mghari', handle: 'nutlope', source: 'https://lawwu.github.io/transcripts/transcript_gcseUQJ6Gbg.html' },
  // Bryan Cantrill, 2026-04
  { text: 'Work costs nothing to an LLM.', who: 'Bryan Cantrill', handle: 'bcantrill', source: 'https://bcantrill.dtrace.org/2026/04/12/the-peril-of-laziness-lost/' },
  // DjangoCon talk, written up on his blog, November 2022
  { text: 'If you build something that people can sign into, that’s not a side-project, it’s an unpaid job.', who: 'Simon Willison', handle: 'simonw', source: 'https://simonwillison.net/2022/Nov/26/productivity/' },
  // TechCrunch interview, May 2026
  { text: "I think it is extremely hard to manage agents if you can't do the job yourself.", who: 'Cat Wu', handle: '_catwu', source: 'https://techcrunch.com/2026/05/13/anthropics-cat-wu-says-that-in-the-future-ai-will-anticipate-your-needs-before-you-know-what-they-are' },
  // Own blog post 'Software Architecture is Overrated, Clear and Simple Design is Underrated'
  { text: 'But I\'ve yet to think "this calls for an abstract factory pattern".', who: 'Gergely Orosz', handle: 'GergelyOrosz', source: 'https://blog.pragmaticengineer.com/software-architecture-is-overrated/' },
  // Mitchell Hashimoto, 2023-04
  { text: 'Blind prompting is not prompt engineering.', who: 'Mitchell Hashimoto', handle: 'mitchellh', source: 'https://mitchellh.com/writing/prompt-engineering-vs-blind-prompting' },
  // The Cognitive Revolution podcast, May 2024
  { text: "You don't have to always try to stay on top of the latest news.", who: 'Alex Albert', handle: 'alexalbert__', source: 'https://www.cognitiverevolution.ai/claude-interpreter-taking-safe-ai-to-market-with-alex-albert-of-anthropic' },
  // Own Bun blog post on rewriting Bun in Rust, July 2026
  { text: 'If you need a paragraph-long comment to justify why the workaround is OK, the code is wrong — fix the code.', who: 'Jarred Sumner', handle: 'jarredsumner', source: 'https://bun.com/blog/bun-in-rust' },
  // Amanda Askell, 2024-12
  { text: 'The boring yet crucial secret behind good system prompts is test-driven development.', who: 'Amanda Askell', handle: 'AmandaAskell', source: 'https://twitter.com/amandaaskell/status/1866207266761760812' },
  // own blog, December 2025
  { text: 'When every code block is wrapped in exception handling, none of them feel exceptional.', who: 'Shreya Shankar', handle: 'sh_reya', source: 'https://www.sh-reya.com/blog/consumption-ai-scale/' },
  // Lex Fridman Podcast #491, Feb 2026
  { text: 'I always thought I liked coding, but really I like building.', who: 'Peter Steinberger', handle: 'steipete', source: 'https://lexfridman.com/peter-steinberger-transcript/' },
  // AI & I podcast with Dan Shipper (Every), 2026
  { text: 'I always wanted computers to work and they didn’t, and now they work.', who: 'Mike Krieger', handle: 'mikeyk', source: 'https://every.to/podcast/transcript-how-to-build-an-agent-native-product' },
  // Dwarkesh Podcast, March 2024
  { text: 'When you care an unbelievable amount, you check all the details and you have this understanding of what could have gone wrong.', who: 'Sholto Douglas', handle: '_sholtodouglas', source: 'https://www.dwarkesh.com/p/sholto-douglas-trenton-bricken' },
  // Open Source Ready, Ep. 26, Heavybit, Nov 2025
  { text: "At a certain point, if you're really good at vibe coding, you're being so unambiguous that you are a programmer.", who: 'Quinn Slack', handle: 'sqs', source: 'https://www.heavybit.com/library/podcasts/open-source-ready/ep-26-the-economics-of-ai-coding-with-quinn-slack' },
  // X post, 12 Nov 2026
  { text: 'I just told my agent "treat me like a tool call" So degrading', who: 'Matt Pocock', handle: 'mattpocockuk', source: 'https://x.com/mattpocockuk/status/2120795868509151239' },
  // X, February 2025
  { text: 'There\'s a new kind of coding I call "vibe coding", where you fully give in to the vibes, embrace exponentials, and forget that the code even exists.', who: 'Andrej Karpathy', handle: 'karpathy', source: 'https://x.com/karpathy/status/1886192184808149383' },
  // Lex Fridman Podcast #461, March 2025
  { text: 'Most of the time I’m not thinking, I’m programming.', who: 'ThePrimeagen', handle: 'ThePrimeagen', source: 'https://lexfridman.com/theprimeagen-transcript/' },
  // "LLMs are mirrors of operator skill", ghuntley.com, Jun 2025
  { text: 'LLMs are essentially mirrors. They mirror the skill of the operator.', who: 'Geoffrey Huntley', handle: 'GeoffreyHuntley', source: 'https://ghuntley.com/mirrors/' },
  // Post summary on the blog cassidoo.co, 2025
  { text: "Vibe coding gets the job done, but there's no thrill in the build.", who: 'Cassidy Williams', handle: 'cassidoo', source: 'https://cassidoo.co/tag/musings' },
  // own blog, April 2011
  { text: 'In the end, it’s the people that you remember more than the work anyway.', who: 'Pamela Fox', handle: 'pamelafox', source: 'https://blog.pamelafox.org/2011/04/twenty-questions-with-myself.html' },
  // Changelog Interviews #658, Sep 2025
  { text: "We need to build a product experience that makes sense to users. And so it's never the user's fault.", who: 'Beyang Liu', handle: 'beyang', source: 'https://changelog.com/podcast/658' },
  // Own blog post 'Claude Agent', July 2025
  { text: 'A bad product insists upon itself - it feels forced.', who: 'McKay Wrigley', handle: 'mckaywrigley', source: 'https://www.mckaywrigley.com/posts/claude-agent' },
  // "Thoughts on slowing the fuck down", mariozechner.at, Mar 2026
  { text: "You'll build fewer features, but the right ones. Learning to say no is a feature in itself.", who: 'Mario Zechner', handle: 'badlogicgames', source: 'https://mariozechner.at/posts/2026-03-25-thoughts-on-slowing-the-fuck-down/' },
  // "Learn In Public", swyx.io, Jun 2018
  { text: 'Make the thing you wish you had found when you were learning.', who: 'swyx', handle: 'swyx', source: 'https://www.swyx.io/learn-in-public' },
  // Addy Osmani, 2026-01
  { text: 'Most “API design” is actually “API retirement.”', who: 'Addy Osmani', handle: 'addyosmani', source: 'https://addyosmani.com/blog/21-lessons/' },
  // Y Combinator, How to Build the Future with Garry Tan, June 2025
  { text: 'One of the siren songs involved in building AI products is optimizing for the demo.', who: 'Michael Truell', handle: 'mntruell', source: 'https://singjupost.com/cursor-ceo-going-beyond-code-superintelligent-ai-agents-transcript/' },
  // "Slop in, slop out", ericzakariasson.com, Sep 2026
  { text: 'What you consume ends up in what you produce.', who: 'Eric Zakariasson', handle: 'ericzakariasson', source: 'https://ericzakariasson.com/posts/slop-in-slop-out' },
  // Interconnects, December 2026
  { text: 'The best colleagues in my life never send me slop.', who: 'Nathan Lambert', handle: 'natolambert', source: 'https://www.interconnects.ai/p/advice-for-new-people-in-ml' },
  // "The Production Function Changed", hyperbo.la, Mar 2026
  { text: 'Now doing it correctly costs the same as doing it shittily.', who: 'Ryan Lopopolo', handle: '_lopopolo', source: 'https://hyperbo.la/w/production-function-changed/' },
  // Cognition blog, Don't Build Multi-Agents, June 2025
  { text: 'But even the smartest human won’t be able to do their job effectively without the context of what they’re being asked to do.', who: 'Walden Yan', handle: 'walden_yan', source: 'https://cognition.ai/blog/dont-build-multi-agents' },
  // Interconnects, December 2026
  { text: 'Good work doesn’t give you the right to being noticed, but it gives you drastically better odds.', who: 'Nathan Lambert', handle: 'natolambert', source: 'https://www.interconnects.ai/p/advice-for-new-people-in-ml' },
  // own blog, April 2011
  { text: 'If I end up writing down an app idea multiple times, well, there’s a good chance I will make it.', who: 'Pamela Fox', handle: 'pamelafox', source: 'https://blog.pamelafox.org/2011/04/twenty-questions-with-myself.html' },
  // X, Dec 11 2026
  { text: 'Shipping hundreds of PRs per day is cool and all… until it’s not.', who: 'Tyler Brown', handle: 'tbrownio', source: 'https://x.com/tbrownio/status/2131211244443202032' },
  // Own video 'How I code with AI changed a lot', 2026 (caption transcript)
  { text: 'I find most developers are trying too hard to engineer their workflows.', who: 'Theo Browne', handle: 'theo', source: 'https://rosetta.to/u/t3dotgg/how-i-code-with-ai-changed-a-lot' },
  // own blog, A Field Guide to Rapidly Improving AI Products
  { text: 'It’s like optimizing your website’s load time while your checkout process is broken – you’re getting better at the wrong thing.', who: 'Hamel Husain', handle: 'HamelHusain', source: 'https://hamel.dev/blog/posts/field-guide/' },
  // DEV post, DevRel in the Age of AI Is A Search for Meaning, July 2026
  { text: 'A premier live event is hard currency. It only happened once, and you were in the room.', who: 'Sam Bhagwat', handle: 'calcsam', source: 'https://dev.to/dailycontext/devrel-in-the-age-of-ai-is-a-search-for-meaning-2j91' },
  // "What I learned building an opinionated and minimal coding agent", mariozechner.at, Nov 2025
  { text: "If I don't need it, it won't be built. And I don't need a lot of things.", who: 'Mario Zechner', handle: 'badlogicgames', source: 'https://mariozechner.at/posts/2025-11-30-pi-coding-agent/' },
  // Lex Fridman Podcast #461, March 2025
  { text: 'I don’t use Neovim because I love Neovim, I use Neovim because I love the instrument I play.', who: 'ThePrimeagen', handle: 'ThePrimeagen', source: 'https://lexfridman.com/theprimeagen-transcript/' },
  // Turing Post interview, 2026
  { text: 'You have to adapt because agents are your new users.', who: 'Clem Delangue', handle: 'ClementDelangue', source: 'https://www.turingpost.com/p/clem-delangue-hugging-face-ai-builders' },
  // own blog, July 2022
  { text: 'Big data can help you tell any story you want, right or wrong.', who: 'Shreya Shankar', handle: 'sh_reya', source: 'https://www.sh-reya.com/blog/phd-year-one/' },
  // Latent Space podcast, August 2025
  { text: 'Impact is not inventing something great. And then nobody using it.', who: 'Jeff Huber', handle: 'jeffreyhuber', source: 'https://www.latent.space/p/chroma' },
  // "Learn In Public", swyx.io, Jun 2018
  { text: 'By far the biggest beneficiary of you trying to help past you is future you.', who: 'swyx', handle: 'swyx', source: 'https://www.swyx.io/learn-in-public' },
  // Own blog, 7 Principles of Rich Web Applications, 2014
  { text: 'If your data updates automatically, so should your code.', who: 'Guillermo Rauch', handle: 'rauchg', source: 'https://rauchg.com/2014/7-principles-of-rich-web-applications' },
  // Baseten interview, Oct 2025
  { text: "I've always been a big believer in anecdotes over data.", who: 'Dax Raad', handle: 'thdxr', source: 'https://www.baseten.co/blog/building-ai-agents-open-code-and-open-source-a-conversation-with-dax/' },
  // The Changelog #412, 2020
  { text: 'If you can’t do the napkin math, it’s probably also too early to go and actually implement the system.', who: 'Simon Eskildsen', handle: 'Sirupsen', source: 'https://changelog.com/podcast/412' },
  // Own blog, Your CI is now the bottleneck, January 2026
  { text: "Your pipeline didn't get slower. Everything around it got faster.", who: 'Jared Palmer', handle: 'jaredpalmer', source: 'https://jaredpalmer.com/blog/your-ci-is-now-the-bottleneck' },
  // Training Data podcast (Sequoia), 2025
  { text: 'Like, writing migrations is the worst thing ever.', who: 'Amjad Masad', handle: 'amasad', source: 'https://sequoiacap.com/podcast/training-data-amjad-masad' },
  // Latent Space podcast, on Answer.AI, 2024
  { text: "I always just build stuff for myself and hope that it'll be useful for somebody else.", who: 'Jeremy Howard', handle: 'jeremyphoward', source: 'https://www.latent.space/p/answerai' },
  // Lex Fridman Podcast #440, August 2024
  { text: 'So I think taking action is the best step to learn.', who: 'Pieter Levels', handle: 'levelsio', source: 'https://lexfridman.com/pieter-levels-transcript/' },
  // Ahead of AI newsletter, The State of LLMs 2025
  { text: 'Today, I still write most of the code I care about myself.', who: 'Sebastian Raschka', handle: 'rasbt', source: 'https://magazine.sebastianraschka.com/p/state-of-llms-2025' },
  // Own blog post 'Do they deserve the gift of your keystrokes?'
  { text: 'The best way to get more email is to reply to it.', who: 'Scott Hanselman', handle: 'shanselman', source: 'https://www.hanselman.com/blog/do-they-deserve-the-gift-of-your-keystrokes' },
  // Lex Fridman Podcast with the Cursor team, October 2024
  { text: 'I think that people’s taste and creative ideas will be magnified.', who: 'Michael Truell', handle: 'mntruell', source: 'https://lexfridman.com/cursor-team-transcript' },
  // "Skill Issue", HumanLayer blog, Mar 2026 (byline: Kyle)
  { text: "We've seen teams ship immense amounts of slop. We've even shipped a little bit of slop ourselves.", who: 'Kyle Mistele', handle: '0xblacklight', source: 'https://www.humanlayer.dev/blog/skill-issue-harness-engineering-for-coding-agents' },
  // Post summary on the blog cassidoo.co, 2025
  { text: 'I do too much thinking about what I want to make, and not enough actually making the thing.', who: 'Cassidy Williams', handle: 'cassidoo', source: 'https://cassidoo.co/tag/musings' },
  // article, October 2026
  { text: "However good the models get, they'll never know your workflows, tools, and quality bar unless you spell them out.", who: 'Patrick Ellis', handle: 'PatOakEllis', source: 'https://patrickellis.io/articles/turn-claude-code-into-a-software-factory' },
  // Latent Space podcast, June 2025
  { text: "So don't spend six months building something that might get tossed down in six months.", who: 'Noam Brown', handle: 'polynoamial', source: 'https://www.latent.space/p/noam-brown' },
  // own blog, on product evals
  { text: 'While building with AI can feel like magic, building AI products still takes elbow grease.', who: 'Eugene Yan', handle: 'eugeneyan', source: 'https://eugeneyan.com/writing/eval-process/' },
  // Own blog post 'Software Architecture is Overrated, Clear and Simple Design is Underrated'
  { text: 'The goal of designing a system should be simplicity.', who: 'Gergely Orosz', handle: 'GergelyOrosz', source: 'https://blog.pragmaticengineer.com/software-architecture-is-overrated/' },
  // Fireside chat with Simon Willison, Jul 2026 (edited transcript)
  { text: "All the Mythical Man-Month stuff — never rewrite — I'm pro-rewriting now.", who: 'Thariq Shihipar', handle: 'trq212', source: 'https://simonwillison.net/2026/Jul/21/cat-and-thariq/' },
  // MLOps Community podcast #319, May 2025
  { text: 'Today, everyone treats LLMs like this magical box that somehow gets the answer right.', who: 'Vaibhav Gupta', handle: 'vaibcode', source: 'https://home.mlops.community/public/videos/getting-ai-apps-past-the-demo' },
  // X, December 2026
  { text: 'taste is out. getting tight up here.', who: 'Peter Steinberger', handle: 'steipete', source: 'https://x.com/steipete/status/2135259805732491376' },
  // Dwarkesh Podcast, March 2024
  { text: 'The best people are people who expand the toolbox dramatically.', who: 'Sholto Douglas', handle: '_sholtodouglas', source: 'https://www.dwarkesh.com/p/sholto-douglas-trenton-bricken' },
  // Fireside chat with Addy Osmani, quoted in O'Reilly Radar, Apr 2026
  { text: 'Now the really important skill is product taste. Even for engineers.', who: 'Cat Wu', handle: '_catwu', source: 'https://www.oreilly.com/radar/everyones-an-engineer-now/' },
  // AI Engineer World's Fair talk, 2025 (caption transcript)
  { text: "I think we all get great ideas at random times and most of us don't write them down.", who: 'Hassan El Mghari', handle: 'nutlope', source: 'https://lawwu.github.io/transcripts/transcript_gcseUQJ6Gbg.html' },
  // AI Engineer World's Fair 2025, talk on GPUs
  { text: "If you have to think about it that hard, you're probably having a bad time.", who: 'Charles Frye', handle: 'charles_irl', source: 'https://lawwu.github.io/transcripts/transcript_y-UGrYbJsJk.html' },
  // X, December 2026
  { text: 'every time a system uses intelligence, it should have the opportunity to discover how to need less intelligence next time.', who: 'Geoffrey Huntley', handle: 'GeoffreyHuntley', source: 'https://x.com/GeoffreyHuntley/status/2135859899032846455' },
  // "Professional Programming: The First 10 Years", thorstenball.com, May 2022
  { text: 'Look at that little program go, holding the internet together, despite the 17 TODOs in it.', who: 'Thorsten Ball', handle: 'thorstenball', source: 'https://thorstenball.com/blog/2022/05/17/professional-programming-the-first-10-years/' },
  // AI & I podcast with Dan Shipper (Every), 2026
  { text: 'You cannot delegate understanding—you’re trying to get to understanding something, and speed there is a real advantage.', who: 'Tibo Sottiaux', handle: 'thsottiaux', source: 'https://every.to/podcast/transcript-how-openai-s-codex-team-uses-their-coding-agent' },
  // own blog, December 2019
  { text: 'No matter how well your job pays, you’re still selling your time for less than what it’s worth.', who: 'Chip Huyen', handle: 'chipro', source: 'https://huyenchip.com/2019/12/23/leaving-nvidia-lessons.html' },
  // essay, July 2026
  { text: 'When outputs become abundant, taste becomes more important.', who: 'Parsa Khazaeepoul', handle: 'ParsaKhaz', source: 'https://kparsa.com/essays/a-computer-you-can-give-responsibility-to' },
  // AI Engineer World's Fair 2025 talk (automatic transcript)
  { text: 'The future belongs to developers who understand how to work with agents, not those who hope that AI will just do the work for them.', who: 'Eno Reyes', handle: 'EnoReyes', source: 'https://lawwu.github.io/transcripts/iheWKg2Tkrk.html' },
  // Own Bun blog post on rewriting Bun in Rust, July 2026
  { text: "If you're about to do something big and expensive, it saves time and money to de-risk it first.", who: 'Jarred Sumner', handle: 'jarredsumner', source: 'https://bun.com/blog/bun-in-rust' },
  // own blog, December 2025
  { text: 'Your job is to deliver code you have proven to work.', who: 'Simon Willison', handle: 'simonw', source: 'https://simonwillison.net/2025/Dec/18/code-proven-to-work/' },
  // "Teach Your AI to Think Like a Senior Engineer", Every, Nov 2025
  { text: "We forgot to retry once. The system won't let us forget again.", who: 'Kieran Klaassen', handle: 'kieranklaassen', source: 'https://every.to/source-code/teach-your-ai-to-think-like-a-senior-engineer' },
  // own blog, advice to young people, June 2024
  { text: 'Your whole life is really built around a couple of good decisions and making as few bad decisions as possible.', who: 'Jason Liu', handle: 'jxnlco', source: 'https://jxnl.co/writing/2024/06/01/advice-to-young-people/' },
  // AI & I podcast with Dan Shipper (Every), 2026, about Burbn
  { text: 'Our biggest mistake was adding functionality over time rather than deleting it.', who: 'Mike Krieger', handle: 'mikeyk', source: 'https://every.to/podcast/transcript-how-to-build-an-agent-native-product' },
  // Daily blog, February 2026
  { text: 'We will always want to do 20% more than the best models can (easily) do.', who: 'Kwindla Hultman Kramer', handle: 'kwindla', source: 'https://www.daily.co/blog/benchmarking-llms-for-voice-agent-use-cases/' },
  // AI & I podcast with Dan Shipper (Every), 2025
  { text: "You can control the inputs. You can't control what happens at the end.", who: 'Scott Wu', handle: 'ScottWu46', source: 'https://every.to/podcast/transcript-d605184b-b24e-49e5-878a-372e68ff8cdb' },
  // "After Automation", Every, May 2026
  { text: 'Slop is visible sameness, repeated ad nauseam.', who: 'Dan Shipper', handle: 'danshipper', source: 'https://every.to/chain-of-thought/after-automation' },
  // Latent Space podcast, January 2024
  { text: "This is a weird future that we've found ourselves in.", who: 'Steve Ruiz', handle: 'steveruizok', source: 'https://www.latent.space/p/tldraw' },
  // AI Engineer Summit, How We Build Effective Agents, February 2025 (automatic transcript)
  { text: 'We have learned the hard way to keep this simple, because any complexity upfront is really going to kill iteration speed.', who: 'Barry Zhang', handle: 'barry_zyj', source: 'https://gist.githubusercontent.com/hchen13/94cdd7bb8177db7e64ffd77e6c8689cd/raw' },
  // "All Code Is Slop (Except Mine)" talk, AI Engineer, 2026 (auto transcript)
  { text: 'The job of being a software engineer is kind of becoming like gardening.', who: 'Lauren Tan', handle: 'poteto', source: 'https://sozai.app/transcript/all-code-is-slop-lauren-tan-spacexsi/' },
  // Conversations with Tyler, episode 221, 2024
  { text: 'I need to have every problem before I can learn the answer to it.', who: 'Tobi Lütke', handle: 'tobi', source: 'https://conversationswithtyler.com/episodes/tobi-lutke' },
  // Own site, Things I Believe
  { text: 'You could have built a prototype during the meeting', who: 'Lee Robinson', handle: 'leerob', source: 'https://leerob.com/beliefs' },
  // The Cognitive Revolution podcast, May 2024
  { text: 'You just put on some music, and you try to write some jailbreaks.', who: 'Alex Albert', handle: 'alexalbert__', source: 'https://www.cognitiverevolution.ai/claude-interpreter-taking-safe-ai-to-market-with-alex-albert-of-anthropic' },
  // Software Engineering Daily, December 2025
  { text: "If you just give all of your context to an LLM and hope it gets it right, it's magic when it does, and it's unsolvable when it doesn't.", who: 'Samuel Colvin', handle: 'samuelcolvin', source: 'https://softwareengineeringdaily.com/wp-content/uploads/2025/11/SED18883-Pydantic-AI.txt' },
  // "Human in the /loop", ericzakariasson.com, Jun 2026
  { text: "Writing the loop is mostly writing how you'd check the work yourself.", who: 'Eric Zakariasson', handle: 'ericzakariasson', source: 'https://ericzakariasson.com/posts/human-in-the-loop' },
  // "Getting AI to Work in Complex Codebases", HumanLayer essay (GitHub)
  { text: 'But a bad line of a plan could lead to hundreds of bad lines of code.', who: 'Dex Horthy', handle: 'dexhorthy', source: 'https://raw.githubusercontent.com/humanlayer/advanced-context-engineering-for-coding-agents/main/ace-fca.md' },
  // Own essay on Gas Town, maggieappleton.com, 2026
  { text: 'The most valuable tools in this new world won’t be the ones that generate the most code fastest.', who: 'Maggie Appleton', handle: 'Mappletons', source: 'https://maggieappleton.com/gastown' },
  // "Tracer Bullets: Keeping AI Slop Under Control", aihero.dev, Jan 2026
  { text: 'When new technology emerges, people get excited and forget to go back to the classics.', who: 'Matt Pocock', handle: 'mattpocockuk', source: 'https://www.aihero.dev/tracer-bullets' },
];

/** The quote for a time's local day, or `steps` after it (before it when negative). Each comes round once before any repeats. */
export function quoteForDay(time: number, steps = 0): Quote {
  const date = new Date(time);
  const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
  const count = QUOTES.length;
  return QUOTES[(((day + steps) % count) + count) % count];
}
