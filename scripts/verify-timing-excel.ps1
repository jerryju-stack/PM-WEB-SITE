param(
    [Parameter(Mandatory=$true)][string]$Workbook,
    [Parameter(Mandatory=$true)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
$inputFile = (Resolve-Path -LiteralPath $Workbook).Path
$output = (New-Item -ItemType Directory -Force -Path $OutputDirectory).FullName
$copy = Join-Path $output 'excel-edited.xlsx'
if (Test-Path -LiteralPath $copy) { throw 'Use an empty output directory.' }
$excel = New-Object -ComObject Excel.Application
try {
    $excel.Visible = $false
    $excel.DisplayAlerts = $false
    $excel.AutomationSecurity = 3
    $book = $excel.Workbooks.Open($inputFile, 0, $true)
    if ($book.RepairMode) { throw 'Excel opened the workbook in repair mode.' }
    $edit = $book.Worksheets.Item(2)
    $view = $book.Worksheets.Item(1)
    $table = $edit.ListObjects.Item('TimingTasks')
    $find = { param($sheet,$wbs)
        foreach ($cell in $sheet.Range('A10:A129').Cells) {
            if ([string]$cell.Value2 -ceq $wbs) { return [int]$cell.Row }
        }
        throw "Missing WBS $wbs"
    }
    $excel.CalculateFullRebuild()
    $book.SaveCopyAs((Join-Path $output 'excel-recalculated.xlsx'))
    $editRow = & $find $edit '8.4'
    $viewRow = & $find $view '8.4'
    $expected = [datetime]::new(2026,4,20).ToOADate()
    if ($view.Cells.Item($viewRow,6).Value2 -ne $expected) {throw 'Wrong recalculated actual finish'}
    $edit.Cells.Item($editRow,7).Formula = [string]($expected+1)
    $excel.CalculateFullRebuild()
    if ($view.Cells.Item($viewRow,6).Value2 -ne ($expected+1)) {throw 'Actual finish did not recalculate'}
    $book.SaveCopyAs($copy)
    $initialArea = $view.PageSetup.PrintArea
    if ($view.Range($initialArea).Rows.Count -ne 121) {throw 'Print area does not cover the sample'}
    $view.ExportAsFixedFormat(0,(Join-Path $output 'timing-print.pdf'))
    $added = $table.ListRows.Add($editRow - 9)
    $added.Range.Cells.Item(1,1).NumberFormat = '@'
    $added.Range.Cells.Item(1,1).Formula = '11'
    $added.Range.Cells.Item(1,2).Formula = 'Insertion check'
    $added.Range.Cells.Item(1,4).Formula = '46500'
    $added.Range.Cells.Item(1,5).Formula = '46500'
    $excel.CalculateFullRebuild()
    $newRow = & $find $view '11'
    if ($view.Cells.Item($newRow,3).Value2 -ne 46500) {throw 'Inserted task did not recalculate'}
    if ($view.Range($view.PageSetup.PrintArea).Rows.Count -ne $newRow) {throw 'Print area did not grow after inserting a task'}
    $view.ExportAsFixedFormat(0,(Join-Path $output 'timing-inserted-print.pdf'))
    $book.SaveCopyAs((Join-Path $output 'excel-inserted.xlsx'))
    Write-Output "Excel $($excel.Version); $($book.Worksheets.Count) worksheets; print area $initialArea to $($view.PageSetup.PrintArea); inserted WBS 11 at view row $newRow"
} finally {
    if ($book) {$book.Close($false)}
    $excel.Quit()
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($excel)
}
