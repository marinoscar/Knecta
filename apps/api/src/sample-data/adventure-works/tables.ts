/**
 * The 13 tables of the Adventure Works sample (#1007): which source file each
 * one comes from, its columns in the order of that file, and its keys, in the
 * order they are loaded in. The same as `examples/adventure-works/lib/tables.mjs`
 * (`__tests__/same-as-example.spec.ts`).
 */
export const SOURCE_COMMIT = 'b062f2c734cf77257c3d1f41860f7e7d857cd1a7';
export const SOURCE_URL = `https://raw.githubusercontent.com/microsoft/sql-server-samples/${SOURCE_COMMIT}/samples/databases/adventure-works/oltp-install-script`;
/** All files together, and the most that one may have. */
export const DOWNLOAD_BYTES = 21_456_242;
export const MAX_FILE_BYTES = 16 * 1024 * 1024;

/** The database that the shipped semantic model names, and the schema of its tables. */
export const DATABASE = 'adventureworks';
export const SCHEMA = 'main';

export interface SampleColumn {
  name: string;
  /** Absent on a column that is not loaded. */
  type?: string;
  skip?: boolean;
  uuid?: boolean;
  trim?: boolean;
  multiline?: boolean;
}

export interface SampleTable {
  name: string;
  file: string;
  sha256: string;
  utf16?: boolean;
  rows: number;
  columns: SampleColumn[];
  key: string[];
  refs?: [column: string, table: string, column: string][];
}

const MONEY = 'numeric(19,4)';
/** A column of the file that is not loaded, because SQL Server computes it. */
const skip = (name: string): SampleColumn => ({ name, skip: true });
const col = (name: string, type: string, extra?: Partial<SampleColumn>): SampleColumn => ({ name, type, ...extra });
const integer = (name: string) => col(name, 'integer');
const money = (name: string) => col(name, MONEY);
const date = (name: string) => col(name, 'date');
const bool = (name: string) => col(name, 'boolean');
const text = (name: string, extra?: Partial<SampleColumn>) => col(name, 'text', extra);
const uuid = (name: string) => text(name, { uuid: true });

/**
 * `refs` are foreign keys: [column, table, column]. `utf16` files are UTF-16LE,
 * the others UTF-8. A `multiline` column may hold line breaks. `trim` drops the
 * padding of a fixed-width code; the padding of the product codes stays, because
 * the sample values of the semantic model have it.
 */
export const TABLES: readonly SampleTable[] = [
  {
    name: 'countryregioncurrency',
    file: 'CountryRegionCurrency.csv',
    sha256: '7391e5dcd3de17d9107d93f11988ef590f02259624d0e70d2ada6d4ea24e200f',
    utf16: true,
    rows: 109,
    columns: [text('countryregioncode'), text('currencycode'), date('modifieddate')],
    key: ['countryregioncode', 'currencycode'],
  },
  {
    name: 'currencyrate',
    file: 'CurrencyRate.csv',
    sha256: '9748eaddfa996aa801c3704ea30bb849fe5b095e2d8d68f96d9f67561d92d398',
    rows: 13532,
    columns: [
      integer('currencyrateid'),
      date('currencyratedate'),
      text('fromcurrencycode'),
      text('tocurrencycode'),
      money('averagerate'),
      money('endofdayrate'),
      date('modifieddate'),
    ],
    key: ['currencyrateid'],
  },
  {
    name: 'productcategory',
    file: 'ProductCategory.csv',
    sha256: '5620dd5abf7457ad70f2753f353074251997eff6aacf8fe58b0d20219553f201',
    rows: 4,
    columns: [integer('productcategoryid'), text('name'), uuid('rowguid'), date('modifieddate')],
    key: ['productcategoryid'],
  },
  {
    name: 'productsubcategory',
    file: 'ProductSubcategory.csv',
    sha256: '55b83e84e205e0459f5d477b8c537612db9572b1f89c3e20b77081258e2a5443',
    rows: 37,
    columns: [integer('productsubcategoryid'), integer('productcategoryid'), text('name'), uuid('rowguid'), date('modifieddate')],
    key: ['productsubcategoryid'],
    refs: [['productcategoryid', 'productcategory', 'productcategoryid']],
  },
  {
    name: 'product',
    file: 'Product.csv',
    sha256: 'f879d40c391cbf5b6d8c469165cc049da81db85a1de21c5e4ae1a02ebc47eae1',
    rows: 504,
    columns: [
      integer('productid'),
      text('NAME'),
      text('productnumber'),
      bool('makeflag'),
      bool('finishedgoodsflag'),
      text('color'),
      integer('safetystocklevel'),
      integer('reorderpoint'),
      money('standardcost'),
      money('listprice'),
      text('size'),
      text('sizeunitmeasurecode'),
      text('weightunitmeasurecode'),
      col('weight', 'numeric(8,2)'),
      integer('daystomanufacture'),
      text('productline'),
      text('class'),
      text('style'),
      integer('productsubcategoryid'),
      integer('productmodelid'),
      date('sellstartdate'),
      date('sellenddate'),
      date('discontinueddate'),
      uuid('rowguid'),
      date('modifieddate'),
    ],
    key: ['productid'],
    refs: [['productsubcategoryid', 'productsubcategory', 'productsubcategoryid']],
  },
  {
    name: 'productdescription',
    file: 'ProductDescription.csv',
    sha256: '4dae6a97eac61dd7de7a2b06fcee3cb8ed0363d3f6c49acdfc2ba9f17b29ddd2',
    utf16: true,
    rows: 762,
    columns: [integer('productdescriptionid'), text('description'), uuid('rowguid'), date('modifieddate')],
    key: ['productdescriptionid'],
  },
  {
    name: 'productmodelproductdescriptionculture',
    file: 'ProductModelProductDescriptionCulture.csv',
    sha256: 'c8d7d75381300da2991d4da9e7732300c02f204260508f49210d47e207f8a323',
    rows: 762,
    columns: [integer('productmodelid'), integer('productdescriptionid'), text('cultureid', { trim: true }), date('modifieddate')],
    key: ['productmodelid', 'productdescriptionid', 'cultureid'],
    refs: [['productdescriptionid', 'productdescription', 'productdescriptionid']],
  },
  {
    name: 'productreview',
    file: 'ProductReview.csv',
    sha256: '219eac3fa40aad1dda7eeadfabe8038c1a64b481d0e2f735d56e2a50d5f97775',
    rows: 4,
    columns: [
      integer('productreviewid'),
      integer('productid'),
      text('reviewername'),
      date('reviewdate'),
      text('emailaddress'),
      integer('rating'),
      text('comments', { multiline: true }),
      date('modifieddate'),
    ],
    key: ['productreviewid'],
    refs: [['productid', 'product', 'productid']],
  },
  {
    name: 'salesterritory',
    file: 'SalesTerritory.csv',
    sha256: '136f821cd8ab6dd0e4634bef93e80b2009f6a222bcceda5408692fa7172a1ee4',
    rows: 10,
    columns: [
      integer('territoryid'),
      text('name'),
      text('countryregioncode'),
      text('group'),
      money('salesytd'),
      money('saleslastyear'),
      money('costytd'),
      money('costlastyear'),
      uuid('rowguid'),
      date('modifieddate'),
    ],
    key: ['territoryid'],
  },
  {
    name: 'salesperson',
    file: 'SalesPerson.csv',
    sha256: '0b2a3f0f88a4b4a739135d8e526d7b2df4c6c2b55aa7729f78f37cf58bdca8dc',
    rows: 17,
    columns: [
      integer('businessentityid'),
      integer('territoryid'),
      money('salesquota'),
      money('bonus'),
      money('commissionpct'),
      money('salesytd'),
      money('saleslastyear'),
      uuid('rowguid'),
      date('modifieddate'),
    ],
    key: ['businessentityid'],
    refs: [['territoryid', 'salesterritory', 'territoryid']],
  },
  {
    name: 'SalesPersonQuotaHistory',
    file: 'SalesPersonQuotaHistory.csv',
    sha256: '77613b66b8feb021643e1cc5deed8f0458d400bc3c2282ce0742883c4c18dc41',
    rows: 163,
    columns: [integer('BusinessEntityID'), date('QuotaDate'), money('SalesQuota'), uuid('rowguid'), date('ModifiedDate')],
    key: ['BusinessEntityID', 'QuotaDate'],
    refs: [['BusinessEntityID', 'salesperson', 'businessentityid']],
  },
  {
    name: 'salesorderheader',
    file: 'SalesOrderHeader.csv',
    sha256: '39a62407de6053505616295bc7f2cec0b2b5c2f5ef0b7e21e5cd218d9135fe85',
    rows: 31465,
    columns: [
      integer('salesorderid'),
      integer('revisionnumber'),
      date('orderdate'),
      date('duedate'),
      date('shipdate'),
      text('STATUS'),
      bool('onlineorderflag'),
      skip('salesordernumber'),
      text('purchaseordernumber'),
      text('accountnumber'),
      integer('customerid'),
      integer('salespersonid'),
      integer('territoryid'),
      integer('billtoaddressid'),
      integer('shiptoaddressid'),
      integer('shipmethodid'),
      integer('creditcardid'),
      text('creditcardapprovalcode'),
      integer('currencyrateid'),
      money('subtotal'),
      money('taxamt'),
      money('freight'),
      money('totaldue'),
      text('comment'),
      uuid('rowguid'),
      date('modifieddate'),
    ],
    key: ['salesorderid'],
    refs: [
      ['salespersonid', 'salesperson', 'businessentityid'],
      ['territoryid', 'salesterritory', 'territoryid'],
      ['currencyrateid', 'currencyrate', 'currencyrateid'],
    ],
  },
  {
    name: 'salesorderdetail',
    file: 'SalesOrderDetail.csv',
    sha256: '8fc2800b51badec92797c4341f314abc7b225dddcfa834f67ce7d492678c762e',
    rows: 121317,
    columns: [
      integer('salesorderid'),
      integer('salesorderdetailid'),
      text('carriertrackingnumber'),
      integer('orderqty'),
      integer('productid'),
      integer('specialofferid'),
      money('unitprice'),
      money('unitpricediscount'),
      skip('linetotal'),
      uuid('rowguid'),
      date('modifieddate'),
    ],
    key: ['salesorderid', 'salesorderdetailid'],
    refs: [
      ['salesorderid', 'salesorderheader', 'salesorderid'],
      ['productid', 'product', 'productid'],
    ],
  },
];
