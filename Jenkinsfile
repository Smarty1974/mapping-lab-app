// Pipeline per Jenkins (es. con Bitbucket Data Center): installa, verifica, crea e pubblica l'immagine.
// Parametri da adattare: registry delle immagini, credenziali, immagini base interne.
pipeline {
  agent any
  options { timestamps(); disableConcurrentBuilds() }
  environment {
    IMAGE = "registry.example.it/mapping-lab/mapping-lab"
    VERSION = "${env.BRANCH_NAME == 'main' ? '0.1.' + env.BUILD_NUMBER : env.BRANCH_NAME.replaceAll('[^A-Za-z0-9._-]', '-') + '-' + env.BUILD_NUMBER}"
  }
  stages {
    stage('Dipendenze') {
      agent { docker { image 'node:22-bookworm-slim'; reuseNode true } }
      steps { sh 'npm ci || npm install' }
    }
    stage('Verifica') {
      agent { docker { image 'node:22-bookworm-slim'; reuseNode true } }
      steps { sh 'npm run typecheck && npm test' }
    }
    stage('Immagine') {
      steps {
        sh 'docker build --build-arg APP_VERSION=$VERSION --build-arg RUN_TESTS=false -t $IMAGE:$VERSION .'
      }
    }
    stage('Pubblica') {
      when { branch 'main' }
      steps {
        withCredentials([usernamePassword(credentialsId: 'registry-mapping-lab', usernameVariable: 'REG_USER', passwordVariable: 'REG_PASS')]) {
          sh 'echo "$REG_PASS" | docker login -u "$REG_USER" --password-stdin ${IMAGE%%/*}'
          sh 'docker push $IMAGE:$VERSION'
        }
      }
    }
  }
}
