const { writeFileSync } = require('fs')
var file = require('./flows.json')


for( var i = 0; i < file.length; i++) {
    if(file[i].type=="ui_text_input") {
        console.log(`Nod namn: ${file[i].name||file[i].label}`)
        file[i].sendOnBlur = true
    }
}
writeFileSync('./flows.json',JSON.stringify(file,null,2))