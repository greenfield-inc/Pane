import os from 'os';
import path from 'path';
import type { NotifyChoice, NotifySubQuestion } from '../../../../shared/types/notify';

/** An approval's options, wherever it keeps them. */
interface Options {
  choices?: NotifyChoice[];
  questions?: NotifySubQuestion[];
}

function eachChoice<T extends Options>(card: T, change: (choice: NotifyChoice) => NotifyChoice): T {
  const changed = { ...card };
  if (card.choices) changed.choices = card.choices.map(change);
  if (card.questions) changed.questions = card.questions.map(question => ({ ...question, choices: question.choices.map(change) }));
  return changed;
}

/** Each option's picture as a full path, read as a link's path is: `~/`, or from the folder it was asked in. */
export function withPicturePaths<T extends Options>(card: T, cwd: string | undefined): T {
  return eachChoice(card, choice => {
    if (choice.image === undefined) return choice;
    const given = choice.image.trim();
    const file = given.startsWith('~/') ? path.join(os.homedir(), given.slice(2)) : given;
    return { ...choice, image: cwd && !path.isAbsolute(file) ? path.resolve(cwd, file) : file };
  });
}

/** The card with only the option pictures `keep` allows: a path from another machine names another file here. */
export function keepingPictures<T extends Options>(card: T, keep: (file: string) => boolean): T {
  return eachChoice(card, ({ image, ...choice }) => (image !== undefined && keep(image) ? { ...choice, image } : choice));
}
