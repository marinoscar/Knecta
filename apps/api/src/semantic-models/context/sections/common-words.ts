/**
 * Words that are also names of tables (SCE.4, #1338). In a text such a word
 * nearly always means itself, so it names its table only with a schema or a
 * column beside it (`sales.order`, `order.status`). In lower case, and only
 * words of four characters or more: a shorter name never counts alone.
 */
export const COMMON_WORDS: ReadonlySet<string> = new Set(
  (
    'access account action active activity address alert amount answer area archive array attribute audit average base batch block body book build business ' +
    'calendar case catalog category cause change channel character check choice city class clone close code column comment common company config contact content context ' +
    'copy cost count country create currency current cycle data database dataset date days default definition delete department description detail details device direction ' +
    'document domain draft each element email empty entity entry error event every example export extra fact factor feature field fields file files filter final first ' +
    'flag folder form format formula from full function general goal grade grant group groups guide header help high history home hour house icon identifier image import index ' +
    'info information input insert instance interval issue item items join kind label language last level library line lines link list load local location lock ' +
    'long lookup machine main manual many mapping mark market master match matter measure media member menu message metadata method metric minute mode model module money month ' +
    'more most name names network next node none note notes notice null number object offer office open operation option options order origin other output owner page parameter ' +
    'parent part parts path pattern people percent period permission person phase phone place plan point policy position post present price primary priority ' +
    'process profile program project property quality quantity quarter query question queue range rank rate reason record records reference region register relation ' +
    'release report request resource response result review role room route rule rules sample schedule schema score search season second section segment select sequence series ' +
    'service session setting settings setup shift side site size sort source space stage standard start state statement status step store stream string style subject summary ' +
    'support system table tables target task team template term test text than that their them then there these they this time timestamp title token tool topic total ' +
    'trace track transfer tree trend type types unit units update usage user users value values version view visit week when where which with word work year ' +
    'years zone'
  ).split(' '),
);
