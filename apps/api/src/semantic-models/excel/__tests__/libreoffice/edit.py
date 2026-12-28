"""Opens a Knecta export in LibreOffice, edits it as a person would, and saves it as .xlsx.

Usage: python3 edit.py <export.xlsx> <folder for the files> <folder to work in>
Run it under a virtual display (`xvfb-run -a`), as `make.ts` does.
"""
import datetime
import os
import subprocess
import sys
import time
import zipfile

import uno
from com.sun.star.beans import PropertyValue
from com.sun.star.table import CellAddress, TableSortField

source, target, work = sys.argv[1:4]
PIPE = "knecta_%d" % os.getpid()
office = subprocess.Popen(
    ["soffice", "--norestore", "--nologo", "-env:UserInstallation=file://" + os.path.join(work, "profile"),
     "--accept=pipe,name=%s;urp;" % PIPE],
    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def prop(name, value):
    return PropertyValue(Name=name, Value=value)


def connect():
    local = uno.getComponentContext()
    resolver = local.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", local)
    for _ in range(120):
        try:
            context = resolver.resolve("uno:pipe,name=%s;urp;StarOffice.ComponentContext" % PIPE)
            return context.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", context)
        except Exception:
            time.sleep(0.5)
    raise RuntimeError("LibreOffice did not answer")


HEADER = 4  # row 5, counted from 0


def columns(sheet):
    found = {}
    for column in range(40):
        text = sheet.getCellByPosition(column, HEADER).getString()
        if text:
            found[text] = column
    return found


def last_row(sheet):
    at = columns(sheet)
    name = at.get("Field", at.get("Name"))
    row = HEADER + 1
    while sheet.getCellByPosition(name, row).getString():
        row += 1
    return row - 1


def row_of(sheet, **cells):
    at = columns(sheet)
    for row in range(HEADER + 1, last_row(sheet) + 1):
        if all(sheet.getCellByPosition(at[header], row).getString() == value for header, value in cells.items()):
            return row
    raise RuntimeError("no row %r" % cells)


def cell(sheet, row, header):
    return sheet.getCellByPosition(columns(sheet)[header], row)


def rows_range(sheet, first, last):
    return sheet.getCellRangeByPosition(0, first, max(columns(sheet).values()), last)


def sort_and_filter(book):
    fields = book.Sheets.getByName("Fields")
    data = rows_range(fields, HEADER + 1, last_row(fields))
    order = TableSortField(Field=columns(fields)["Field"], IsAscending=False)
    descriptor = data.createSortDescriptor()
    for item in descriptor:
        if item.Name == "SortFields":
            item.Value = uno.Any("[]com.sun.star.table.TableSortField", (order,))
        if item.Name == "ContainsHeader":
            item.Value = False
    uno.invoke(data, "sort", (uno.Any("[]com.sun.star.beans.PropertyValue", tuple(descriptor)),))
    # What a filter leaves out stays in the file, hidden
    dataset = columns(fields)["Dataset"]
    for row in range(HEADER + 1, last_row(fields) + 1):
        if fields.getCellByPosition(dataset, row).getString() != "orders":
            fields.Rows.getByIndex(row).IsVisible = False


def move_and_add_columns(book):
    fields = book.Sheets.getByName("Fields")
    total = row_of(fields, Dataset="orders", Field="total")
    cell(fields, total, "Description").setString("Amount with tax.")
    end = last_row(fields)
    # Description to the front
    fields.Columns.insertByIndex(0, 1)
    old = columns(fields)["Description"]
    fields.moveRange(CellAddress(Sheet=fields.RangeAddress.Sheet, Column=0, Row=HEADER),
                     fields.getCellRangeByPosition(old, HEADER, old, end).RangeAddress)
    fields.Columns.removeByIndex(old, 1)
    # A column of their own in the middle
    fields.Columns.insertByIndex(3, 1)
    fields.getCellByPosition(3, HEADER).setString("My notes")
    for row in range(HEADER + 1, end + 1):
        fields.getCellByPosition(3, row).setString("note %d" % row)


def delete_row(book):
    fields = book.Sheets.getByName("Fields")
    fields.Rows.removeByIndex(row_of(fields, Dataset="orders", Field="customer_id"), 1)


def copy_row(book):
    fields = book.Sheets.getByName("Fields")
    total = row_of(fields, Dataset="orders", Field="total")
    after = last_row(fields) + 1
    fields.copyRange(CellAddress(Sheet=fields.RangeAddress.Sheet, Column=0, Row=after),
                     rows_range(fields, total, total).RangeAddress)
    cell(fields, after, "Field").setString("total_net")


def delete_title_rows(book):
    for name in ("Datasets", "Fields", "Relationships", "Metrics", "Domains"):
        book.Sheets.getByName(name).Rows.removeByIndex(0, HEADER)


def delete_sheet(book):
    book.Sheets.removeByName("Metrics")


def typed_values(book):
    fields = book.Sheets.getByName("Fields")
    cell(fields, row_of(fields, Dataset="orders", Field="total"), "Description").setValue(1234.5)
    day = cell(fields, row_of(fields, Dataset="orders", Field="id"), "Description")
    day.setValue((datetime.date(2026, 12, 28) - datetime.date(1899, 12, 30)).days)
    formats = book.NumberFormats
    locale = uno.createUnoStruct("com.sun.star.lang.Locale")
    key = formats.queryKey("YYYY-MM-DD", locale, False)
    day.NumberFormat = formats.addNew("YYYY-MM-DD", locale) if key == -1 else key
    cell(fields, row_of(fields, Dataset="orders", Field="customer_id"), "Label").setFormula('="Buyer "&(1+1)')


def link_another_workbook(book):
    fields = book.Sheets.getByName("Fields")
    cell(fields, row_of(fields, Dataset="orders", Field="total"), "Description").setFormula(
        "='file://%s'#$Sheet1.A1" % os.path.join(work, "other.ods"))


def make_other(desktop):
    other = desktop.loadComponentFromURL("private:factory/scalc", "_blank", 0, (prop("Hidden", True),))
    other.Sheets.getByIndex(0).getCellByPosition(0, 0).setString("Text of another workbook")
    other.storeToURL("file://" + os.path.join(work, "other.ods"), (prop("FilterName", "calc8"),))
    other.close(True)


def anonymise(path):
    """The link holds the folder it was made in; give it a neutral one."""
    with zipfile.ZipFile(path) as book:
        parts = [(info, book.read(info)) for info in book.infolist()]
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as book:
        for info, data in parts:
            book.writestr(info, data.replace(work.encode(), b"/home/someone"))


EDITS = {
    "resaved": lambda book: None,
    "sorted-filtered": sort_and_filter,
    "columns-moved": move_and_add_columns,
    "row-deleted": delete_row,
    "row-copied": copy_row,
    "title-rows-deleted": delete_title_rows,
    "sheet-deleted": delete_sheet,
    "typed-values": typed_values,
    "external-link": link_another_workbook,
}

try:
    desktop = connect()
    make_other(desktop)
    for name, edit in EDITS.items():
        book = desktop.loadComponentFromURL("file://" + source, "_blank", 0,
                                            (prop("Hidden", True), prop("UpdateDocMode", 3)))
        edit(book)
        book.calculateAll()
        path = os.path.join(target, name + ".xlsx")
        book.storeToURL("file://" + path, (prop("FilterName", "Calc MS Excel 2007 XML"),))
        book.close(True)
        if name == "external-link":
            anonymise(path)
        print("saved", name)
    desktop.terminate()
finally:
    try:
        office.wait(timeout=30)
    except subprocess.TimeoutExpired:
        office.kill()
