/**
 * Test helpers: a ZIP writer and a small stand-in for the BIRD Mini-Dev
 * archive, built under the OS temp folder (BM.21, #258). Same layout and
 * file formats as the publisher's archive, a few rows instead of 1 GB.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { crc32, deflateRawSync } from 'zlib';

/** Write a ZIP (deflated entries) holding `files`. */
export function writeZip(file: string, files: Record<string, string | Buffer>): void {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const deflated = deflateRawSync(data);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, deflated);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(deflated.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + deflated.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  fs.writeFileSync(file, Buffer.concat([...locals, cd, end]));
}

export function tempDir(prefix = 'knecta-public-pack-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** A plain pg_dump of two tables in the shape BIRD's `BIRD_dev.sql` has. */
export const STAND_IN_DUMP = `--
-- PostgreSQL database dump
--

SET statement_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET default_table_access_method = heap;

--
-- Name: customers; Type: TABLE; Schema: public; Owner: xiaolongli
--

CREATE TABLE public.customers (
    customerid bigint NOT NULL,
    segment text,
    currency text
);


ALTER TABLE public.customers OWNER TO xiaolongli;

CREATE TABLE public."order" (
    order_id bigint NOT NULL,
    customerid bigint,
    "Amount (EUR)" real,
    note text
);

ALTER TABLE public."order" OWNER TO xiaolongli;

COPY public.customers (customerid, segment, currency) FROM stdin;
1\tSME\tEUR
2\tLAM\tCZK
3\tKAM\tEUR
4\tSME\t\\N
\\.


COPY public."order" (order_id, customerid, "Amount (EUR)", note) FROM stdin;
10\t1\t12.5\tit's a tab:\\there
11\t2\t7\tline\\nbreak
12\t3\t\\N\t\\N
\\.


ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_pkey PRIMARY KEY (customerid);

ALTER TABLE ONLY public."order"
    ADD CONSTRAINT order_customer_fkey FOREIGN KEY (customerid) REFERENCES public.customers(customerid);

GRANT ALL ON TABLE public.customers TO xiaolongli;
`;

export const STAND_IN_QUESTIONS = [
  {
    question_id: 1471,
    db_id: 'debit_card_specializing',
    question: 'How many customers pay in EUR?',
    evidence: "pay in EUR refers to Currency = 'EUR'",
    SQL: "SELECT COUNT(*) FROM customers WHERE currency = 'EUR'",
    difficulty: 'simple',
  },
  {
    question_id: 1472,
    db_id: 'debit_card_specializing',
    question: 'What is the total order amount of SME customers?',
    evidence: '',
    SQL: 'SELECT SUM(T2."Amount (EUR)") FROM customers AS T1 INNER JOIN "order" AS T2 ON T1.customerid = T2.customerid WHERE T1.segment = \'SME\'',
    difficulty: 'moderate',
  },
  {
    question_id: 1473,
    db_id: 'debit_card_specializing',
    question: 'Which customer has no currency?',
    evidence: null,
    SQL: 'SELECT customerid FROM customers WHERE no_such_column IS NULL',
    difficulty: 'challenging',
  },
];

export const STAND_IN_CSV =
  '\uFEFForiginal_column_name,column_name,column_description,data_format,value_description\r\n' +
  'CustomerID,,identification of the customer,integer,\r\n' +
  'Segment,client segment,client segment,text,\r\n' +
  'Currency,,Currency,text,"EUR: euro\r\nCZK: Czech koruna"\r\n';

/** Build the stand-in `minidev.zip` in a new temp folder; returns its path. */
export function buildBirdStandIn(dir = tempDir()): string {
  const file = path.join(dir, 'minidev.zip');
  writeZip(file, {
    'minidev/MINIDEV/mini_dev_postgresql.json': JSON.stringify(STAND_IN_QUESTIONS),
    'minidev/MINIDEV_postgresql/BIRD_dev.sql': STAND_IN_DUMP,
    'minidev/MINIDEV/dev_databases/debit_card_specializing/database_description/customers.csv': STAND_IN_CSV,
    '__MACOSX/minidev/._junk': 'x',
  });
  return file;
}
